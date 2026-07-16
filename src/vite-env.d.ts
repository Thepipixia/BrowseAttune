/// <reference types="vite/client" />

declare module "*.module.less" {
  const classes: Readonly<Record<string, string>>;
  export default classes;
}
