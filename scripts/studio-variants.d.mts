export function installedStudio(folder?:string):Promise<{
  manifest:{files:Record<string,string>};
  beta:boolean;
}>;
export function checkStudioBuild(tools:readonly string[],options?:{
  folder?:string;
  files?:Record<string,string>;
}):Promise<void>;
