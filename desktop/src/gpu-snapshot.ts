export function gpuSnapshot(features: object, basic: unknown) {
  const devices = (basic as { gpuDevice?: unknown[] })?.gpuDevice;
  return {
    features: Object.fromEntries(Object.entries(features).filter(([key, value]) =>
      /^[a-z_0-9]{1,48}$/.test(key) && typeof value === 'string' && /^[a-z_]{1,48}$/.test(value))),
    devices: Array.isArray(devices) ? devices.slice(0, 8).map(device => {
      const d = device as Record<string, unknown>;
      return { active: d?.active === true, vendorId: Number(d?.vendorId), deviceId: Number(d?.deviceId),
        driverVersion: typeof d?.driverVersion === 'string' && /^[\d.]{1,40}$/.test(d.driverVersion) ? d.driverVersion : undefined };
    }) : [],
  };
}
