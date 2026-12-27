// Resolves extensionless relative imports to .ts files. Only runs when Node cannot find the file as written.
export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (err) {
    const extensionless = /^\.\.?\//.test(specifier) && !/\.[a-z]+$/i.test(specifier);
    if (err?.code === 'ERR_MODULE_NOT_FOUND' && extensionless) return nextResolve(`${specifier}.ts`, context);
    throw err;
  }
}
