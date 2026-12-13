import { readFileSync } from 'node:fs';
import { AppStudioError } from './model.mjs';
import { exportFiles } from './export.mjs';

// Run the checked-in renderer only. Neither provider output nor exported HTML is evaluated.
const runtime = readFileSync(new URL('./runtime.js', import.meta.url), 'utf8');
export async function verifyDesign(spec) {
  const { JSDOM } = await import('jsdom');
  const { window: w } = new JSDOM(exportFiles(spec, 'quality-check', 1, true)['index.html'], {
    runScripts: 'outside-only',
  });
  const doc = w.document,
    errors = [];
  w.addEventListener('error', (e) => errors.push(e.message));
  const assert = (ok, why) => {
    if (!ok || errors.length) throw new AppStudioError('Preview failed the ' + why + ' test.', 422);
  };
  const buttons = () => [...doc.querySelectorAll('button')];
  const click = (label) => {
    const b = buttons().find((x) => x.textContent === label);
    assert(b, 'navigation');
    b.click();
  };
  try {
    w.HTMLDialogElement.prototype.showModal ??= function () {
      this.open = true;
    };
    w.HTMLDialogElement.prototype.close ??= function () {
      this.remove();
    };
    w.eval('const IS_PREVIEW=true, STORAGE_KEY="quality";\n' + runtime);
    assert(doc.querySelector('h1')?.textContent === spec.tagline, 'dashboard');
    for (const [i, c] of spec.collections.entries()) {
      assert(c.id !== 'home' && !c.fields.some((f) => f.id === 'id'), 'reserved identifiers');
      doc.querySelectorAll('nav button')[i + 1].click();
      click('Add ' + c.singular);
      const controls = doc.querySelectorAll('dialog form input,dialog form select');
      assert(controls.length === c.fields.length, 'form');
      controls.forEach((el, k) => {
        const f = c.fields[k];
        if (f.type === 'checkbox') el.checked = true;
        else
          el.value = { text: 'Studio sample', date: '2026-01-11', number: '7', select: f.options[0] }[f.type];
      });
      click('Save ' + c.singular);
      assert(doc.querySelectorAll('article').length === c.records.length + 1, 'create');
      const search = doc.querySelector('input[type=search]');
      search.value = '__absent_' + crypto.randomUUID();
      search.dispatchEvent(new w.Event('input'));
      assert(!doc.querySelector('article'), 'search');
      search.value = '';
      search.dispatchEvent(new w.Event('input'));
      click('Edit');
      click('Save ' + c.singular);
      click('Delete');
      click('Confirm');
      await Promise.resolve();
      await new Promise((resolve) => setImmediate(resolve));
      assert(doc.querySelectorAll('article').length === c.records.length, 'edit and delete');
    }
    return [
      'Design validated',
      'Dashboard rendered',
      spec.collections.length + ' collections tested',
      'Create, search, edit and delete passed',
      'Web export generated',
    ];
  } finally {
    w.close();
  }
}
