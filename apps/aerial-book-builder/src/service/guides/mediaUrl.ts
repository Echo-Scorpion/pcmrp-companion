// Dev serves the generated files from the same ignored dist folder that
// Tauri embeds at its application root. Keep them out of Vite's public inputs.
export function mediaUrl(path: string) {
  return import.meta.env.DEV ? '/dist' + path : path;
}
