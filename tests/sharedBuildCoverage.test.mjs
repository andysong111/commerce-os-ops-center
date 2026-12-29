import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {load} from "js-yaml";

const groups = {
  "ci": [
    "receipt-live-price-canary-preflight-ci",
    "stage8-legacy-model-recovery-ci",
    "stage8-legacy-order-history-shadow-ci",
    "stage8-proven-sku-sales-gap-live-audit-ci",
    "stage8-provisional-decision-envelope",
    "stage8-provisional-decision-evidence-gate-ci",
    "stage8-provisional-execution-gate-ci",
    "stage8-provisional-inventory-band-validation",
    "stage8-provisional-inventory-diagnostics-ci",
    "stage8-purchase-candidate-identity-audit",
    "stage8-stored-monthly-gap-envelope-ci"
  ],
  "fast-purchase-mvp-ci": [
    "stage8-fullcoverage-historical-order-evidence-ci",
    "stage8-historical-goodskey-model-crosswalk-ci",
    "stage8-provisional-estimate-candidate-ci",
    "stage8-purchase-candidate-shopling-identity-audit-ci"
  ],
  "fast-purchase-internal-draft-ci": [
    "fast-purchase-draft-handoff-ci"
  ]
};
function job(name) {
  const workflow = load(readFileSync('.github/workflows/'+name+'.yml', 'utf8'));
  return {on: workflow.on, ...Object.values(workflow.jobs)[0]};
}
function profile(steps) {
  const builds = steps.filter(step => step.run === "npm run build");
  assert.equal(builds.length, 1);
  const config = {...builds[0].env};
  // These URL and key values are synthetic per-workflow placeholders.
  for (const k of ['NEXT_PUBLIC_SUPABASE_URL','NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY','SUPABASE_SECRET_KEY']) {
    if (k in config) {
      assert.match(config[k], k.endsWith('URL') ? /^https:\/\/[a-z0-9-]+\.supabase\.co$/ :
        k === 'SUPABASE_SECRET_KEY' ? /^sb_secret_[a-z0-9_]+$/ : /^sb_publishable_[a-z0-9_]+$/);
      config[k]=true;
    }
  }
  return config;
}
function collect(steps) {
  const targets = new Set();
  for (const step of steps) {
    assert.deepEqual(Object.keys(step).sort(),['name','run']);
    const match=/^(node (?:--experimental-strip-types )?--test|npx eslint) (.+)$/.exec(step.run);
    assert.ok(match,step.name);
    for(const file of match[2].split(/\s+/)) {
      assert.match(file,/^(src|tests)\/[\w./[\]-]+$/);
      targets.add(match[1]+" "+file);
    }
  }
  return [...targets].sort();
}
for (const [key, members] of Object.entries(groups)) {
  test('all test modes, lint paths and build settings from '+key+' siblings remain on every PR', () => {
    const main=job(key);
    assert.equal(main.on.pull_request,null);
    assert.ok(Object.hasOwn(main.on,'workflow_dispatch'));
    const expected=[];
    for(const member of members) {
      const item=job(member);
      assert.equal(item['runs-on'],main['runs-on']);
      assert.equal(item.steps.length,6);
      assert.deepEqual(item.steps.slice(0,3),main.steps.slice(0,3));
      assert.deepEqual(profile(item.steps),profile(main.steps));
      if (member !== 'stage8-provisional-inventory-band-validation') {
        assert.ok(Object.hasOwn(item.on,'workflow_dispatch'));
      }
      for(const file of [member,key]) assert.ok(item.on.pull_request.paths.includes('.github/workflows/'+file+'.yml'));
      expected.push(...item.steps.slice(3,5));
    }
    const selected=main.steps.filter(s=>s.name?.startsWith("Shared regression "));
    assert.deepEqual(collect(selected),collect(expected));
  });
}
