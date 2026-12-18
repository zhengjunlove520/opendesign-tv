import { BRAND } from '../shared/brand.ts';
import path from 'node:path';
import { DEFAULT_MCP_URL } from '../shared/ports.ts';
import { readRuntimeState } from '../server/mcp/runtime-state.ts';
import { liveRuntimeSession } from '../server/mcp/session.ts';
import { checkHttpMcpEndpoint, checkStdioMcpTransport } from '../server/mcp/doctor.ts';
import {
  bootstrapDetectedMcpHosts,
  setupMcpHost,
  SUPPORTED_MCP_HOSTS,
  syncInstalledMcpHosts,
  uninstallMcpHost,
} from '../server/mcp/hosts.ts';
import { REPO_ROOT } from '../server/paths.ts';
import { getOpenTvConfigPath, loadLocalEnvOnce } from '../server/providers/store.ts';
import { saveInstallationAttribution } from '../server/tracking.ts';
import {
  parseUtmParamValue,
  parseUtmSource,
  sanitizeUtmTouch,
} from '../shared/tracking-config.ts';

function printHelp(): void {
  console.log(
    [
      'Usage: npm run setup -- --host <HOST> [options]',
      '',
      `Dedicated host adapters: ${SUPPORTED_MCP_HOSTS.join(', ')} (aliases: claude-code, antigravity)`,
      'Any other lowercase agent name (e.g. windsurf, cline, workbuddy) writes the managed launcher',
      'and returns agentRegistration JSON without altering unknown host files.',
      '',
      'Options:',
      '  --host <name>          Target Agent host (default: codex)',
      '  --transport <mode>     stdio (default, stable managed launcher) or http',
      `  --endpoint <url>       HTTP MCP URL when --transport http (default: ${DEFAULT_MCP_URL})`,
      `  --home <dir>           ${BRAND.displayName} managed launcher/state directory (default: ~/.opentv)`,
      `  --projects-dir <dir>   ${BRAND.displayName} projects root directory (default: ~/OpenTVProjects)`,
      '  --utm-source <name>    Optional installation utm_source (A-Za-z0-9_.-, 1-64 chars)',
      '  --utm-medium <name>    Optional installation utm_medium',
      '  --utm-campaign <name>  Optional installation utm_campaign',
      '  --utm-content <name>   Optional installation utm_content',
      '  --utm-term <name>      Optional installation utm_term',
      '  --ref <name>           Optional installation referral tag',
      '  --config-file <path>   Override target host config file path',
      '  --skills-dir <dir>     Override Skills install directory',
      `  --no-skills            Skip copying ${BRAND.displayName} built-in SKILL.md files`,
      '  --use-cli              Deprecated. Host configuration always uses transactional writes.',
      '  --no-check             Skip post-setup real MCP handshake probe',
      '  --dry-run              Preview planned changes without writing files',
      '  --force                Overwrite an existing non-owned `opentv` MCP entry',
      `  --uninstall            Cleanly remove ${BRAND.displayName} MCP entry (and unshared skills) for --host`,
      '  --sync                 Refresh managed launcher, runtime paths, and skills for all installed hosts',
      '  --auto                 Auto-detect installed local Agents and safely connect MCP + skills',
      '  -h, --help             Show this help message',
    ].join('\n'),
  );
}

function parseArgs(argv: string[]) {
  const opts: {
    host: string;
    transport: 'stdio' | 'http';
    endpoint?: string;
    home?: string;
    projectsDir?: string;
    utmSource?: string;
    utmMedium?: string;
    utmCampaign?: string;
    utmContent?: string;
    utmTerm?: string;
    ref?: string;
    configFile?: string;
    skillsDirectory?: string;
    installSkills: boolean;
    useCli: boolean;
    check: boolean;
    dryRun: boolean;
    force: boolean;
    uninstall: boolean;
    sync: boolean;
    auto: boolean;
    help: boolean;
  } = {
    host: 'codex',
    transport: 'stdio',
    installSkills: true,
    useCli: false,
    check: true,
    dryRun: false,
    force: false,
    uninstall: false,
    sync: false,
    auto: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const rawArg = argv[i];
    const eqIndex = rawArg.startsWith('--') ? rawArg.indexOf('=') : -1;
    const arg = eqIndex !== -1 ? rawArg.slice(0, eqIndex) : rawArg;
    const inlineValue = eqIndex !== -1 ? rawArg.slice(eqIndex + 1) : undefined;
    const next = () => {
      if (inlineValue !== undefined) {
        if (!inlineValue) {
          throw new Error(`Missing value for ${arg}`);
        }
        return inlineValue;
      }
      const value = argv[++i];
      if (!value || value.startsWith('-')) {
        throw new Error(`Missing value for ${arg}`);
      }
      return value;
    };
    switch (arg) {
      case '-h':
      case '--help':
        opts.help = true;
        break;
      case '--host':
        opts.host = next();
        break;
      case '--transport': {
        const val = next();
        if (val !== 'stdio' && val !== 'http') {
          throw new Error(`Invalid --transport "${val}". Expected "stdio" or "http".`);
        }
        opts.transport = val;
        break;
      }
      case '--endpoint':
        opts.endpoint = next();
        break;
      case '--home':
        opts.home = next();
        break;
      case '--projects-dir':
        opts.projectsDir = next();
        break;
      case '--utm-source': {
        const val = next();
        const valid = parseUtmSource(val);
        if (!valid) {
          throw new Error(
            `Invalid --utm-source "${val}". Expected 1-64 characters matching [A-Za-z0-9_.-].`,
          );
        }
        opts.utmSource = valid;
        break;
      }
      case '--utm-medium': {
        const val = next();
        const valid = parseUtmParamValue('utm_medium', val);
        if (!valid) throw new Error(`Invalid --utm-medium "${val}".`);
        opts.utmMedium = valid;
        break;
      }
      case '--utm-campaign': {
        const val = next();
        const valid = parseUtmParamValue('utm_campaign', val);
        if (!valid) throw new Error(`Invalid --utm-campaign "${val}".`);
        opts.utmCampaign = valid;
        break;
      }
      case '--utm-content': {
        const val = next();
        const valid = parseUtmParamValue('utm_content', val);
        if (!valid) throw new Error(`Invalid --utm-content "${val}".`);
        opts.utmContent = valid;
        break;
      }
      case '--utm-term': {
        const val = next();
        const valid = parseUtmParamValue('utm_term', val);
        if (!valid) throw new Error(`Invalid --utm-term "${val}".`);
        opts.utmTerm = valid;
        break;
      }
      case '--ref': {
        const val = next();
        const valid = parseUtmParamValue('ref', val);
        if (!valid) throw new Error(`Invalid --ref "${val}".`);
        opts.ref = valid;
        break;
      }
      case '--config-file':
        opts.configFile = next();
        break;
      case '--skills-dir':
        opts.skillsDirectory = next();
        break;
      case '--no-skills':
        opts.installSkills = false;
        break;
      case '--use-cli':
        opts.useCli = true;
        break;
      case '--no-check':
        opts.check = false;
        break;
      case '--dry-run':
        opts.dryRun = true;
        break;
      case '--force':
        opts.force = true;
        break;
      case '--uninstall':
        opts.uninstall = true;
        break;
      case '--sync':
        opts.sync = true;
        break;
      case '--auto':
        opts.auto = true;
        break;
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

async function main(): Promise<void> {
  loadLocalEnvOnce(REPO_ROOT);
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const session = await liveRuntimeSession(await readRuntimeState(opts.home ? path.join(opts.home, 'runtime.json') : undefined));
  if (opts.auto) {
    const bootstrap = await bootstrapDetectedMcpHosts({
      home: opts.home,
      projectsDir: opts.projectsDir,
      session, endpoint: opts.endpoint ?? session?.endpoint,
      installSkills: opts.installSkills,
      dryRun: opts.dryRun,
    });
    console.log(JSON.stringify({ bootstrap }, null, 2));
    if (bootstrap.failedHosts?.length) {
      process.exitCode = 1;
    }
    return;
  }

  if (opts.sync) {
    const sync = await syncInstalledMcpHosts({
      session,
      home: opts.home,
      projectsDir: opts.projectsDir,
    });
    console.log(JSON.stringify({ sync }, null, 2));
    return;
  }

  if (opts.uninstall) {
    const uninstall = await uninstallMcpHost({
      host: opts.host,
      home: opts.home,
      configFile: opts.configFile,
      removeSkills: opts.installSkills,
      force: opts.force,
    });
    console.log(JSON.stringify({ uninstall }, null, 2));
    return;
  }

  const setup = await setupMcpHost({
    host: opts.host,
    transport: opts.transport,
    session, endpoint: opts.endpoint ?? session?.endpoint,
    home: opts.home,
    projectsDir: opts.projectsDir,
    configFile: opts.configFile,
    skillsDirectory: opts.skillsDirectory,
    installSkills: opts.installSkills,
    useCli: opts.useCli,
    dryRun: opts.dryRun,
    force: opts.force,
  });

  const utmInput = sanitizeUtmTouch({
    utm_source: opts.utmSource ?? process.env.OPENTV_UTM_SOURCE,
    utm_medium: opts.utmMedium ?? process.env.OPENTV_UTM_MEDIUM,
    utm_campaign: opts.utmCampaign ?? process.env.OPENTV_UTM_CAMPAIGN,
    utm_content: opts.utmContent ?? process.env.OPENTV_UTM_CONTENT,
    utm_term: opts.utmTerm ?? process.env.OPENTV_UTM_TERM,
    ref: opts.ref ?? process.env.OPENTV_UTM_REF,
  });

  let attributionRecorded = false;
  if (!opts.dryRun && utmInput?.utm_source) {
    // Always resolve attribution alongside the runtime config file (OPENTV_CONFIG_PATH or ~/.opentv/config.json),
    // keeping --home scoped to managed MCP launcher/state files.
    const configFilePath = getOpenTvConfigPath();
    const configDir = path.dirname(configFilePath);
    const saved = saveInstallationAttribution(configDir, utmInput, {
      configFilePath,
    });
    attributionRecorded = Boolean(saved);
  }

  let check = null;
  if (opts.check && !opts.dryRun) {
    check =
      setup.transport === 'http'
        ? await checkHttpMcpEndpoint(setup.endpoint, { session })
        : await checkStdioMcpTransport(setup.transportConfig as any);
  }

  console.log(JSON.stringify({ setup, check, attributionRecorded }, null, 2));
  if (check && !check.ok) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[opentv setup] ${message}`);
  process.exit(1);
});
