// This repository checks browser and Worker code in one DOM project.
// Only import the runtime class type, without installing Worker globals.
declare module 'cloudflare:workers' {
  export const WorkerEntrypoint: typeof import('@cloudflare/workers-types').CloudflareWorkersModule.WorkerEntrypoint;
}
