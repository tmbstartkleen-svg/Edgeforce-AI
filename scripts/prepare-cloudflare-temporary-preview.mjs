import fs from 'node:fs';
import path from 'node:path';

const source=path.resolve('dist/server/wrangler.json');
const target=path.resolve('dist/server/wrangler.temporary.json');
if(!fs.existsSync(source))throw new Error('generated Wrangler config is missing');

const config=JSON.parse(fs.readFileSync(source,'utf8'));
config.name='edgeforce-ai-v108-preview';
delete config.account_id;
delete config.route;
delete config.routes;
delete config.triggers;
// A temporary Worker uses its top-level bindings, not the named Preview block.
// Do not copy any production D1 IDs or durable state bindings into it.
delete config.d1_databases;
delete config.durable_objects;
delete config.migrations;
delete config.previews;

const sourceVars=config.vars&&typeof config.vars==='object'?config.vars:{};
const commit=process.env.GITHUB_SHA||process.env.PREVIEW_BUILD_COMMIT||'';
if((commit&&!/^[a-f0-9]{40}$/.test(commit))||(process.env.CI==='true'&&!commit))throw Error('Valid preview build commit required');
config.vars={
  MODEL_VERSION:'edgeforce-v119',
  DEPLOYMENT_PLATFORM:'cloudflare',
  DEPLOYMENT_ENV:'preview',
  ...(commit?{DEPLOYMENT_COMMIT:commit}:{}),
  DEFAULT_BANKROLL:String(sourceVars.DEFAULT_BANKROLL||'1000'),
  ALLOW_DEMO_DATA:'false',
  EDGEFORCE_SLO_TARGET:String(sourceVars.EDGEFORCE_SLO_TARGET||'0.99')
};

fs.writeFileSync(target,JSON.stringify(config,null,2)+'\n');
console.log(JSON.stringify({
  ok:true,
  target:'dist/server/wrangler.temporary.json',
  main:config.main,
  name:config.name,
  variableCount:Object.keys(config.vars).length
}));


// Authenticated named Previews must use explicitly isolated settings. Never
// import production variables or scheduled triggers into a PR preview.
const preview=JSON.parse(fs.readFileSync(source,'utf8'));
delete preview.route;
delete preview.routes;
delete preview.triggers;
delete preview.d1_databases;
preview.vars={...config.vars};
preview.previews={vars:{...config.vars}};
const previewTarget=path.resolve('dist/server/wrangler.preview.json');
fs.writeFileSync(previewTarget,JSON.stringify(preview,null,2)+'\n');
console.log(JSON.stringify({ok:true,target:'dist/server/wrangler.preview.json',name:preview.name,variableCount:Object.keys(preview.vars).length}));
