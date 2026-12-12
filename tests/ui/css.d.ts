/** `styles.css` is imported as text by the UI harness build (esbuild `text` loader). */
declare module '*.css' {
  const content: string
  export default content
}
