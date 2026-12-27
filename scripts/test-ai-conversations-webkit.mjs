import {build} from 'vite';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawn} from 'node:child_process';
const root=process.cwd(),output=process.argv[2]?resolve(process.argv[2]):await mkdtemp(join(tmpdir(),'officer-ai-results-')),temp=await mkdtemp(join(tmpdir(),'officer-ai-conversations-'));
await mkdir(output,{recursive:true});
try{
 await build({configFile:false,publicDir:false,logLevel:'error',build:{target:'es2022',outDir:join(temp,'bundle'),lib:{entry:join(root,'scripts/test-ai-conversations-webkit-entry.ts'),name:'OfficerDocumentRegression',formats:['iife'],fileName:()=> 'markdown.js'}}});
 const input=join(temp,'input.json'),result=join(temp,'result.json');await writeFile(input,'{}');
 await new Promise((resolve,reject)=>{const child=spawn('swift',[join(root,'scripts/test-document-webkit.swift'),join(temp,'bundle/markdown.js'),input,result],{stdio:'inherit'});child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(Error('WebKit check failed: '+code)));});
 const report=JSON.parse(await readFile(result,'utf8'));for(const[name,data]of Object.entries(report.artifacts))await writeFile(join(output,name),Buffer.from(data,'base64'));delete report.artifacts;await writeFile(join(output,'webkit-result.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));if(report.errors.length)process.exitCode=1;
}finally{await rm(temp,{recursive:true,force:true});if(!process.argv[2])await rm(output,{recursive:true,force:true});}
