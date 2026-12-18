export function updateProtocolFor(isolated: boolean) {
  return isolated ? 'opentv-update-candidate' : 'opentv-update';
}

// Chromium can prepend switches when forwarding second-instance on Windows.
// Never strip switches from the payload or let unrelated arguments through.
function chromiumSwitches(args: readonly string[]) {
  const seen = new Set<string>();
  for (const arg of args) {
    const name = arg.split('=', 1)[0];
    if (seen.has(name)) return false;
    seen.add(name);
    if (arg !== '--allow-file-access-from-files' &&
        !/^--source-app-id(?:=[^\s:]+)?$/.test(arg) &&
        !/^--original-process-start-time(?:=\d+)?$/.test(arg)) return false;
  }
  return true;
}

export function toastRequest(args: readonly string[], data?: unknown) {
  const forwarded = data !== null && typeof data === 'object' && 'updateToast' in data;
  if (!forwarded && !args.some(arg => /^opentv-update(?:-candidate)?:/i.test(arg))) return;

  // Prefer the original lock payload. An explicit rejection (null) or a
  // disagreement must never fall back to argv or normal project navigation.
  const uri = forwarded ? data.updateToast : args.at(-1);
  const valid = typeof uri === 'string' && uri === args.at(-1) && args.at(-2) === '--' &&
    chromiumSwitches(args.slice(0, -2)) &&
    /^opentv-update(?:-candidate)?:\/\/restart\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(uri);
  return { updateToast: valid ? uri : null };
}

// The registry probe is only needed when displaying a Windows update toast.
// Without it, use the same foreground activation as an unowned protocol.
export async function ownsUpdateProtocol(...args: Parameters<typeof import('./windowsUpdateToast.ts').ownsUpdateProtocol>) {
  try {
    return await (await import('./windowsUpdateToast.ts')).ownsUpdateProtocol(...args);
  } catch {
    // fail-open: an unavailable verifier cannot authorize protocol activation.
    return false;
  }
}

export async function updateReadiness(sidecar: { origin: string; apiToken?: string }) {
  try {
    return await (await import('./updatePolicy.ts')).updateReadiness(sidecar.origin, sidecar.apiToken);
  } catch {
    // fail-open: the existing unavailable path prevents an automatic restart.
    return 'unavailable' as const;
  }
}
