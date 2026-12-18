import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

export function checkWindowsImports(table) {
  const imports = [...table.matchAll(/^\s*DLL Name:\s*([^\r\n]+)/gmi)].map(match => match[1].trim());
  if (!imports.length) throw new Error('Cannot verify desktop-tools.dll imports');
  for (const name of imports) {
    if (!/^(kernel32|advapi32|msvcrt|ucrtbase|api-ms-win-crt-[a-z]+-l\d+-\d+-\d+)\.dll$/i.test(name)) {
      throw new Error('Unexpected DLL dependency in desktop-tools.dll: ' + name);
    }
  }
}

export function buildWindowsTools(directory, source = join(import.meta.dirname, '../native/windows-tools.c')) {
  const output = join(directory, 'desktop-tools.dll');
  execFileSync('gcc', ['-m64', '-O2', '-s', '-shared', '-static-libgcc', '-Werror=implicit-function-declaration',
    source, '-ladvapi32', '-o', output], { windowsHide: true });
  const opts = { windowsHide: true, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } };
  const objdump = execFileSync('gcc', ['-print-prog-name=objdump'], opts).trim();
  checkWindowsImports(execFileSync(objdump, ['-p', output], opts));
}
