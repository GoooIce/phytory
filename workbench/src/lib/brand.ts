import identity from '../../brand.json' with { type: 'json' };

/** Display identity only. Persisted keys, schemas and historical records keep
 * their original genieyumi identifiers. Images are served separately from JS. */
export const BRAND = Object.freeze({
  ...identity,
  assets: Object.freeze(Object.fromEntries(
    Object.entries(identity.assets).map(([key, filename]) => [key, `/thoughtdag/brand/${filename}`]),
  ) as Record<keyof typeof identity.assets, string>),
});
