import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { liveRuntimeSession } from '../server/mcp/session.ts';
import { checkHttpMcpEndpoint, checkStdioMcpTransport } from '../server/mcp/doctor.ts';
import {
  DEFAULT_OPENTV_PORT,
  readRuntimeState,
  resolveOpenTvHome,
} from '../server/mcp/runtime-state.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function parseArgs(argv: string[]) {
  let transport: 'stdio' | 'http' | 'both' = 'stdio';
  let url: string | undefined;
  let launcher: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      const val = argv[++i];
      if (!val || val.startsWith('-')) {
        throw new Error(`Missing value for ${arg}`);
      }
      return val;
    };
    if (arg === '--transport') {
      const val = next();
      if (val === 'stdio' || val === 'http' || val === 'both') transport = val;
      else throw new Error(`Invalid --transport "${val}". Expected stdio, http, or both.`);
    } else if (arg === '--url' || arg === '--endpoint') {
      url = next();
    } else if (arg === '--launcher') {
      launcher = next();
    } else if (arg === '-h' || arg === '--help') {
      console.log(
        [
          'Usage: npm run mcp:check -- [--transport stdio|http|both] [--url <endpoint>] [--launcher <path>]',
          '',
          'Runs a real MCP initialize -> tools/list -> resources/list -> opentv_list_projects',
          'handshake with secret redaction and stdout pollution checks.',
        ].join('\n'),
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return { transport, url, launcher };
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const runtime = await readRuntimeState();
  const explicitLauncher = opts.launcher ? path.resolve(opts.launcher) : undefined;
  if (explicitLauncher && !existsSync(explicitLauncher)) {
    throw new Error(`Specified MCP launcher does not exist: ${explicitLauncher}`);
  }
  const managedLauncher = explicitLauncher ?? path.join(resolveOpenTvHome(), 'run-mcp.mjs');
  const stdioConfig = existsSync(managedLauncher)
    ? { type: 'stdio' as const, command: process.execPath, args: [managedLauncher] }
    : {
        type: 'stdio' as const,
        command: process.execPath,
        args: ['--experimental-strip-types', path.join(REPO_ROOT, 'mcp', 'index.ts')],
        cwd: REPO_ROOT,
      };
  const endpoint =
    opts.url ?? runtime?.mcpUrl ?? `http://127.0.0.1:${DEFAULT_OPENTV_PORT}/mcp`;

  const stdio =
    opts.transport === 'http' ? null : await checkStdioMcpTransport(stdioConfig);
  const http =
    opts.transport === 'stdio' ? null : await checkHttpMcpEndpoint(endpoint, { session: await liveRuntimeSession(runtime) });
  const ok = (stdio ? stdio.ok : true) && (http ? http.ok : true);

  console.log(JSON.stringify({ ok, stdio, http }, null, 2));
  if (!ok) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[opentv mcp:check] ${message}`);
  process.exit(1);
});
