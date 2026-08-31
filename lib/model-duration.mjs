/**
 * Return the duration values supported by a model catalog entry.
 * Keeping this helper small lets the UI share one safe default across
 * providers without embedding account-specific settings.
 */
export function durationOptions(model = {}) {
  if (Array.isArray(model.duration?.values) && model.duration.values.length) {
    return model.duration.values.map(Number).filter(Number.isFinite);
  }
  const min = Number(model.duration?.min);
  const max = Number(model.duration?.max);
  if (Number.isFinite(min) && Number.isFinite(max)) {
    const values = [min];
    if (max !== min) values.push(max);
    return values;
  }
  return [5, 8, 10];
}

export function defaultDuration(model = {}) {
  return durationOptions(model)[0] ?? 5;
}
