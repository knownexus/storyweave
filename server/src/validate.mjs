import { StoryError } from './errors.mjs';

/** Validate tool arguments against a small JSON-Schema subset; unknown arguments are rejected. */
export function validateArgs(schema, value, path = 'arguments') {
  const bad = (msg) => {
    throw new StoryError('ARGUMENT_INVALID', `${path}: ${msg}`);
  };
  if (Array.isArray(schema.type)) {
    if (value === null && schema.type.includes('null')) return;
    const rest = schema.type.filter((t) => t !== 'null');
    if (rest.length !== 1) bad('unsupported schema type list');
    return validateArgs({ ...schema, type: rest[0] }, value, path);
  }
  switch (schema.type) {
    case 'object': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) bad('expected an object');
      for (const key of schema.required ?? []) if (!(key in value)) bad(`missing ${key}`);
      for (const [key, v] of Object.entries(value)) {
        if (!Object.hasOwn(schema.properties, key)) bad(`unknown argument ${key}`);
        validateArgs(schema.properties[key], v, key);
      }
      return;
    }
    case 'string':
      if (typeof value !== 'string') bad('expected a string');
      if (value.length < (schema.minLength ?? 0) || value.length > (schema.maxLength ?? 100_000)) bad('length out of range');
      if (schema.pattern && !new RegExp(schema.pattern).test(value)) bad('does not match the required pattern');
      if (schema.enum && !schema.enum.includes(value)) bad(`must be one of ${schema.enum.join(', ')}`);
      return;
    case 'integer':
      if (!Number.isInteger(value) || value < (schema.minimum ?? 0) || value > (schema.maximum ?? Number.MAX_SAFE_INTEGER)) bad('expected an integer in range');
      return;
    case 'boolean':
      if (typeof value !== 'boolean') bad('expected a boolean');
      return;
    case 'array':
      if (!Array.isArray(value) || value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? 100)) bad('array length out of range');
      value.forEach((item, i) => validateArgs(schema.items, item, `${path}[${i}]`));
      return;
    default:
      bad(`unsupported schema type ${schema.type}`);
  }
}
