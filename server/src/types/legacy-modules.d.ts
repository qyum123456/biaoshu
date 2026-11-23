declare module 'adm-zip';
declare module 'markdown-it';
declare module 'markdown-it-task-lists';
declare module '*.mjs' {
  export function convertPathToMarkdown(...args: any[]): Promise<string>;
  export function detectFileFormat(...args: any[]): Promise<string>;
  const value: any;
  export default value;
}
