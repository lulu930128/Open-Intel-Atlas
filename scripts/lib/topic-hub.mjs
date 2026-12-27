import { spawnSync } from "node:child_process";
import { constants } from "node:buffer";

export function hubRequest(plan) {
  const env={};
  for(const name of ["SystemDrive","ProgramData","SystemRoot","PATH","PATHEXT","USERPROFILE","LOCALAPPDATA",
    "APPDATA","TEMP","TMP","TMPDIR","PROJECT_TEST_TEMP"]) {
    if(process.env[name]) env[name]=process.env[name];
  }
  const child=spawnSync("py",["-3.12","-I","-X","utf8","-B",
    "C:/project/Compute Hub/integrations/shards_v1.py"],{
    windowsHide:true,env,input:JSON.stringify(plan),encoding:"utf8",timeout:330000,
    maxBuffer:constants.MAX_STRING_LENGTH
  });
  if(child.error || child.status!==0) {
    let code="HUB_UNCONFIRMED";
    try {
      const msg=JSON.parse(child.stderr);
      if(/^[A-Z_0-9]{1,64}$/.test(msg.code)) code=msg.code;
      if(/^[0-9a-f]{32}$/.test(msg.job_id)) console.error(JSON.stringify({job_id:msg.job_id}));
    } catch { /* Never echo child errors or data. */ }
    throw Error(code);
  }
  return JSON.parse(child.stdout);
}
