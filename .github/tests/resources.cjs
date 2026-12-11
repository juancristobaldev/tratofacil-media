const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const yaml=require('js-yaml');
const root=path.resolve(__dirname,'../..');
const workflow=yaml.load(fs.readFileSync(path.join(root,'.github/workflows/deploy.yml'),'utf8'));
test('resource deployment binds digest and never globally prunes or rebuilds the VPS',()=>{
  const build=workflow.jobs['build-and-push'];
  assert.equal(build.outputs.digest,'${{ steps.build.outputs.digest }}');
  const steps=workflow.jobs['deploy-vps'].steps;
  const ssh=steps.find(s=>s.uses?.startsWith('appleboy/ssh-action@'));
  assert.equal(ssh.with.fingerprint,'${{ secrets.VPS_HOST_FINGERPRINT }}');
  assert.match(ssh.with.script,/@\$\{\{ needs.build-and-push.outputs.digest \}\}/);
  assert.match(ssh.with.script,/flock -w 600/);
  assert.match(ssh.with.script,/DOCKER_CONFIG="\$registry_auth"/);
  assert.match(ssh.with.script,/--no-build --pull never/);
  assert.doesNotMatch(ssh.with.script,/\bprune\b.*-[af]|compose (?:build|down)|docker logout|migrate resolve/);
  const guard=steps[0];
  assert.equal(guard.env.DEPLOY_ENABLED,'${{ vars.VPS_IMAGE_DEPLOY_ENABLED }}');
  assert.ok(steps.indexOf(guard)<steps.indexOf(ssh));
  for(const enabled of ['', 'false']){
    const result=spawnSync('bash',['-c',guard.run],{env:{PATH:process.env.PATH,DEPLOY_ENABLED:enabled,HOST_FINGERPRINT:'SHA256:'+'A'.repeat(43)}});
    assert.notEqual(result.status,0);
  }
});
test('image keeps production-only dependencies and excludes local private/build inputs',()=>{
  const docker=fs.readFileSync(path.join(root,'Dockerfile'),'utf8');
  assert.match(docker,/npm (?:ci|prune) --omit=dev/);
  assert.doesNotMatch(docker,/\|\|\s*npm install/);
  assert.match(docker,/RUN node -e/);
  const ignore=fs.readFileSync(path.join(root,'.dockerignore'),'utf8').split('\n');
  for(const pattern of ['.env*','**/.env*','**/node_modules','.git'])assert.ok(ignore.includes(pattern));
});
