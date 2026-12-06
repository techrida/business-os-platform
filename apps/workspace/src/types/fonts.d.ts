// A font file imported from code is its URL, as the bundler serves it.
declare module '*.woff2' {
  const src: string;
  export default src;
}
