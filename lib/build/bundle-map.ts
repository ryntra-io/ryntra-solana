/*
 * The browser bundle's map, for measuring what a page's JavaScript is made of.
 *
 * `RYNTRA_BUNDLE_MAP=<file>` on a build writes one JSON file: every client chunk the build emitted, with its files and
 * the modules inside it (path relative to the repository, size before minifying). `node scripts/perf/bundle-map.mjs`
 * reads it beside the build's own route manifest and tells, per screen, which packages and folders its JavaScript
 * weighs. Unset — every deploy — the build is exactly as before.
 */

type Module = { identifier?: () => string; nameForCondition?: () => string | null; size?: () => number; rootModule?: Module; modules?: Iterable<Module> };
type Chunk = { name?: string | null; id?: string | number | null; files: Iterable<string> };
type Compilation = {
  chunks: Iterable<Chunk>;
  chunkGraph: { getChunkModulesIterable: (chunk: Chunk) => Iterable<Module> };
};
type Compiler = { hooks: { afterEmit: { tapPromise: (name: string, fn: (compilation: Compilation) => Promise<void>) => void } } };
type WebpackConfig = { plugins?: unknown[] };

function pathOf(module: Module, root: string): string | null {
  const name = module.nameForCondition?.() ?? null;
  if (!name) return null;
  const clean = name.replace(/\\/g, "/");
  const at = clean.indexOf(root);
  return at >= 0 ? clean.slice(at + root.length).replace(/^\//, "") : clean;
}

/** The webpack config with the map's writer on the client compile, when the variable names a file. */
export function withBundleMap<T extends WebpackConfig>(config: T, isServer: boolean, out = process.env.RYNTRA_BUNDLE_MAP): T {
  if (isServer || !out) return config;
  const root = process.cwd().replace(/\\/g, "/");
  (config.plugins ??= []).push({
    apply(compiler: Compiler) {
      compiler.hooks.afterEmit.tapPromise("RyntraBundleMap", async (compilation) => {
        const chunks: unknown[] = [];
        for (const chunk of compilation.chunks) {
          const modules: Record<string, number> = {};
          for (const mod of compilation.chunkGraph.getChunkModulesIterable(chunk)) {
            const inner = mod.modules ? [...mod.modules] : [mod];
            for (const part of inner) {
              const path = pathOf(part, root);
              if (path) modules[path] = (modules[path] ?? 0) + (part.size?.() ?? 0);
            }
          }
          chunks.push({ id: chunk.id, name: chunk.name ?? null, files: [...chunk.files], modules });
        }
        const { writeFile } = await import("node:fs/promises");
        await writeFile(out, JSON.stringify({ chunks }));
      });
    },
  });
  return config;
}
