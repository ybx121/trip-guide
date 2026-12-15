declare module 'markdown-it-attrs' {
  const plugin: import('markdown-it').PluginSimple;
  export default plugin;
}
declare module 'markdown-it-bracketed-spans' {
  const plugin: import('markdown-it').PluginSimple;
  export default plugin;
}
declare module 'markdown-it-task-lists' {
  const plugin: import('markdown-it').PluginWithOptions<{ enabled: boolean; label: boolean }>;
  export default plugin;
}
declare module 'subset-font' {
  export default function subsetFont(buffer: Buffer, text: string, options: { targetFormat: 'woff2' }): Promise<Buffer>;
}
declare module 'virtual:trip-guide' {
  const trips: import('./content/types').CompiledTrip[];
  export default trips;
}
declare module 'virtual:offline-resources' {
  const manifest: import('./offline/resources').ResourceManifest;
  export default manifest;
}
