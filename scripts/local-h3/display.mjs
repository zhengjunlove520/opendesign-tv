// Supplement missing DRM data and Intel Mac reports without treating a display
// name alone as evidence of Vulkan support or changing engine selection.
function detectDisplay(platform, safeExec) {
  if (platform === 'win32') return; // Already queried through CIM.
  const output = platform === 'darwin'
    ? safeExec('system_profiler', ['SPDisplaysDataType'])
    : safeExec('lspci', ['-nn']);
  let candidate;
  for (const line of output.split(/\r?\n/)) {
    const name = line.match(/(?:VGA compatible controller|3D controller|Display controller|Chipset Model)(?: \[\w+\])?:\s*(.+)/i)?.[1];
    if (!name) continue;
    const vendor = /\b(AMD|Radeon|Advanced Micro Devices)\b/i.test(name) ? 'amd'
      : /\bIntel\b/i.test(name) ? 'intel' : undefined;
    if (!vendor) continue;
    const display = { vendor, name };
    if (/\bArc\b|\bRadeon(?:\(TM\))? (?:RX|Pro)\b/i.test(name)) return display;
    candidate ??= display;
  }
  return candidate;
}

export function describeDisplay(hardware, evalResult, safeExec) {
  if (hardware.gpuVendor === 'unknown') {
    const display = detectDisplay(hardware.platform, safeExec);
    if (display) {
      hardware.gpuVendor = display.vendor;
      hardware.gpuName = display.name;
    }
  }
  if (evalResult.recommendationCode === 'hardware_below_threshold' &&
      (hardware.gpuVendor === 'amd' || hardware.gpuVendor === 'intel')) {
    evalResult.summary = `${hardware.gpuName} detected. ${evalResult.summary}`;
  }
}
