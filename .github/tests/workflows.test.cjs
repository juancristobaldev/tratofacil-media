// REGRESSION: inspect the real deployment DAG and standalone test tooling.
const { readFileSync } = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const yaml = require('js-yaml');
require('./resources.cjs');

const root = path.resolve(__dirname, '../..');
const read = (file) => readFileSync(path.join(root, file), 'utf8');
const workflow = yaml.load(read('.github/workflows/deploy.yml'));
const pushOnly = "github.event_name == 'push' && (github.ref == 'refs/heads/main' || github.ref == 'refs/heads/staging')";
const needs = (job) => [].concat(job.needs || []);

function validate(w) {
  assert.deepEqual(w.on.push.branches, ['main', 'staging']);
  assert.ok(Object.hasOwn(w.on, 'pull_request'));
  assert.deepEqual(Object.keys(w.on).sort(), ['pull_request', 'push']);
  assert.deepEqual(Object.keys(w.jobs).sort(), ['build-and-push', 'deploy-vps', 'quality']);
  assert.deepEqual(needs(w.jobs['build-and-push']), ['quality']);
  assert.deepEqual(needs(w.jobs['deploy-vps']), ['build-and-push']);
  assert.equal(w.jobs.quality.if, undefined);
  assert.equal(w.jobs['build-and-push'].if, pushOnly);
  assert.equal(w.jobs['deploy-vps'].if, pushOnly);
  assert.deepEqual(w.permissions, { contents: 'read' });
  assert.equal(w.jobs.quality.permissions, undefined);
  assert.equal(w.jobs['build-and-push'].permissions.packages, 'write');
  assert.deepEqual(w.jobs['deploy-vps'].permissions, { contents: 'read', packages: 'read' });
  assert.equal(w.concurrency['cancel-in-progress'], false);
  assert.ok(w.concurrency.group.includes('${{ github.ref }}'));
  for (const job of Object.values(w.jobs)) {
    assert.equal(job['continue-on-error'], undefined);
    assert.ok(job['timeout-minutes'] > 0);
    for (const step of job.steps) {
      assert.equal(step['continue-on-error'], undefined);
      assert.equal(step.if, undefined);
      if (step.uses === 'actions/checkout@v4') {
        assert.equal(step.with.ref, '${{ github.sha }}');
        assert.equal(step.with['persist-credentials'], false);
        assert.equal(step.with.repository, undefined);
      }
    }
  }
  const quality = w.jobs.quality.steps;
  assert.equal(quality.find((s) => s.uses === 'actions/setup-node@v4').with['node-version'], '20');
  assert.deepEqual(quality.filter((s) => s.run).map((s) => s.run), [
    'npm ci', 'node --test .github/tests/workflows.test.cjs',
    'npm run typecheck', 'npm test -- --runInBand --no-cache',
  ]);
  assert.equal(quality.some((s) => s.uses?.includes('docker/') || s.uses?.includes('ssh-action')), false);
}

test('PR quality and push-only quality -> build/push -> deploy use the same SHA', () => validate(workflow));

test('guard rejects missing gates, failure bypass and PR publication', () => {
  for (const mutate of [
    (w) => { delete w.jobs['build-and-push'].needs; },
    (w) => { w.jobs['deploy-vps'].needs = []; },
    (w) => { w.jobs['build-and-push'].if = 'always()'; },
    (w) => { delete w.jobs['deploy-vps'].if; },
    (w) => { w.jobs.quality['continue-on-error'] = true; },
    (w) => { w.jobs.quality.steps.find((s) => s.run === 'npm run typecheck').if = 'false'; },
  ]) {
    const broken = structuredClone(workflow);
    mutate(broken);
    assert.throws(() => validate(broken));
  }
});

test('Jest and TypeScript tooling is local and locked', () => {
  const pkg = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(pkg.scripts.test, 'jest --config jest.config.js --watchman=false');
  assert.equal(pkg.scripts.typecheck, 'tsc --noEmit --incremental false');
  for (const [name, version] of Object.entries({ jest: '29.7.0', 'ts-jest': '29.4.6', '@types/jest': '29.5.14' })) {
    assert.equal(pkg.devDependencies[name], version);
    assert.equal(lock.packages[''].devDependencies[name], version);
    assert.equal(lock.packages['node_modules/' + name].version, version);
  }
  assert.doesNotMatch(read('jest.config.js'), /\.\.\//);
  const config = require(path.join(root, 'jest.config.js'));
  const transform = Object.values(config.transform)[0];
  assert.equal(transform[0], 'ts-jest');
  assert.deepEqual(transform[1].tsconfig.types, ['jest', 'node']);
});

test('workflow shell steps parse without executing deployment', () => {
  for (const job of Object.values(workflow.jobs)) {
    for (const step of job.steps.filter((s) => s.run)) {
      const result = spawnSync('bash', ['-n'], { input: step.run, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
    }
  }
});
