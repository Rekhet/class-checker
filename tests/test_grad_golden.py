"""Characterization tests for the graduation audit (_gradAuditBlock).

The audit's rules are dense (tracks, 택N groups, 수리통계, recognition caps,
교양 buckets with flexible areas), and nothing checked its output before. For
every graduation spec this runs the audit on four synthetic transcripts built
deterministically from the catalog and records, per transcript, whether the
entry passes and every "have / need" figure the page shows. A change in any of
them fails the test: intended changes regenerate the snapshot with

    UPDATE_GOLDEN=1 python -m pytest web/tests/test_grad_golden.py

and the diff of tests/golden/grad_audit.json is the review.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import unittest

from _harness import WebTestCase


GOLDEN = Path(__file__).resolve().parent / "golden" / "grad_audit.json"

AUDIT_ALL = """
async () => {
  // Transcripts come from the newest year whose terms are all past: its
  // catalog no longer changes, so only code changes move the snapshot. The
  // base year moves once a year; regenerate the snapshot then.
  const idx = await _loadGradIndex();
  const areaCodes = await _loadAreaCodes();
  const codeEquiv = await _loadCodeEquiv();
  const di = await dataIndex();
  const years = [...new Set(di.terms.map((t) => t.year))];
  const year = years.filter((y) => di.terms.every((t) => t.year !== y || t.status === "past"))
    .sort().reverse()[0];
  if (!year) throw new Error("no year with every term past in data/classes/index.json"
    + " (export it with YEAR/SEM set)");
  const catalog = (await Promise.all(di.terms.filter((t) => t.year === year)
    .map((t) => termRows(t.year, t.term)))).flat();
  const byCode = new Map();
  for (const c of [...catalog].sort((a, b) => (a.sbjt_cd < b.sbjt_cd ? -1 : a.sbjt_cd > b.sbjt_cd ? 1 : 0)))
    if (!byCode.has(c.sbjt_cd)) byCode.set(c.sbjt_cd, c);
  const asRow = (c) => ({ name: c.name, sbjt_cd: c.sbjt_cd, credits: Number(c.credits) || 0,
    cls: c.classification || [], dept: c.department || "", college: c.college || "" });
  const gyo = [...byCode.values()].filter((c) => (c.classification || []).includes("교양"))
    .slice(0, 80).map(asRow);
  const out = {};
  for (const ie of [...idx].sort((a, b) => (a.file < b.file ? -1 : 1))) {
    const spec = await _loadGradSpec(ie.file);
    if (!spec) { out[ie.file] = "unloadable"; continue; }
    const entry = { type: _gradIsInter(ie.major) ? "union" : "main", major: ie.major, year: String(ie.batch) };
    const list = [entry];
    const track = _gradTrackOf(spec, entry, list);
    const required = await _gradRequired(spec, entry.year);
    const ruleset = await _loadGyo(spec.general);
    const depts = [...(spec.major_select_match?.departments || []),
                   ...(spec.major_required_match?.departments || [])];
    const req = new Set([...required.map((c) => c.code),
      ...((track.required && track.required.all) || []).map((c) => c.code)].filter(Boolean));
    for (const g of [...((track.required && track.required.groups) || []),
                     ...((track.required && track.required.choose) || [])]) {
      const need = g.min_courses ?? (g.pool || []).length;
      let added = 0;
      for (const c of (g.pool || [])) {
        if (added >= need) break;
        if (c.code && byCode.has(c.code)) { req.add(c.code); added++; }
      }
    }
    const reqRows = [...req].map((code) => byCode.get(code)).filter(Boolean).map(asRow);
    // 전공선택 alone up to the track's whole 전공 minimum: generous on purpose,
    // so the credit bars are met whenever the catalog offers enough courses
    const sel = [];
    let cr = 0;
    const ugVals = [...byCode.values()].filter((c) => (c.classification || []).includes("학사"));
    const nonUgVals = [...byCode.values()].filter((c) => !(c.classification || []).includes("학사"));
    for (const c of [...ugVals, ...nonUgVals]) {
      if (cr >= (track.major_min_credits || 0) + 3) break;
      if (req.has(c.sbjt_cd) || !(c.classification || []).includes("전선")) continue;
      if (!_matchesDeptRule(c, spec.major_select_match) && !_matchesDeptRule(c, spec.major_required_match)) continue;
      sel.push(asRow(c)); cr += Number(c.credits) || 0;
    }
    // "graduate": each 교양 bucket filled from its own areas (round-robin, so
    // pick_min_areas is met), the named 필수 교양, then any course until the
    // spec's total — the transcript that should pass wherever the rules can.
    const isLegacy = ruleset?.era === "2022" || ((ruleset && ruleset.buckets) || []).some((b) => b.key === "world");
    const fineOf = (sb) => (isLegacy && areaCodes.legacy_world?.[sb])
      || (areaCodes.exceptions || {})[sb] || (areaCodes.codes || {})[String(sb).split(".")[0]] || "";
    const grad = [...reqRows, ...sel];
    const usedG = new Set(grad.map((r) => r.sbjt_cd));
    const addByCodeList = (codes) => {
      for (const cd of codes || []) {
        const c = byCode.get(cd);
        if (c && !usedG.has(c.sbjt_cd)) { grad.push(asRow(c)); usedG.add(c.sbjt_cd); return Number(c.credits) || 0; }
      }
      return 0;
    };
    const engTiers = areaCodes.english_tiers || {};
    const engAllSet = new Set([...(engTiers.basic || []), ...(engTiers.eng1 || []), ...(engTiers.eng2 || []), ...(engTiers.adv || [])]);
    const jungSet = new Set(areaCodes.junggeup || []);
    for (const bk of (ruleset && ruleset.buckets) || []) {
      const pools = (bk.areas || []).map((a) => [...byCode.values()].filter((c) =>
        (c.classification || []).includes("교양") && fineOf(c.sbjt_cd) === a && !usedG.has(c.sbjt_cd)));
      let got = 0;
      if ((bk.key === "writing" || bk.key === "writingB") && ruleset.writing_req?.items?.length) {
        for (const it of ruleset.writing_req.items) got += addByCodeList(it.codes);
      }
      if (bk.key === "foreign" && ruleset.foreign_req) {
        const fr = ruleset.foreign_req;
        const mode = fr.mode || (fr.english_progression ? "hum_progression" : "");
        if (mode === "hum_progression") {
          got += addByCodeList(engTiers.adv || []);
          const secPool = [...byCode.values()].filter((c) => (c.classification || []).includes("교양") && fineOf(c.sbjt_cd) === "foreign" && !engAllSet.has(c.sbjt_cd) && !usedG.has(c.sbjt_cd));
          const jungOne = secPool.find((c) => jungSet.has(c.sbjt_cd) || jungSet.has(codeEquiv[c.sbjt_cd] || c.sbjt_cd));
          if (jungOne) { grad.push(asRow(jungOne)); usedG.add(jungOne.sbjt_cd); got += Number(jungOne.credits) || 0; }
          let secGot = jungOne ? (Number(jungOne.credits) || 0) : 0;
          for (const c of secPool) {
            if (secGot >= (fr.second_lang_min || 9)) break;
            if (usedG.has(c.sbjt_cd)) continue;
            grad.push(asRow(c)); usedG.add(c.sbjt_cd); secGot += Number(c.credits) || 0; got += Number(c.credits) || 0;
          }
        } else {
          got += addByCodeList([...(engTiers.adv || []), ...(engTiers.eng2 || []), ...(engTiers.eng1 || [])]);
        }
      }
      for (const am of bk.area_min || []) {
        let amGot = 0;
        for (const a of am.areas || []) {
          const c = [...byCode.values()].find((x) =>
            (x.classification || []).includes("교양") && fineOf(x.sbjt_cd) === a && !usedG.has(x.sbjt_cd));
          if (c && amGot < am.min) {
            grad.push(asRow(c)); usedG.add(c.sbjt_cd); amGot += Number(c.credits) || 0; got += Number(c.credits) || 0;
          }
        }
      }
      for (let round = 0; got < bk.min + 3 && pools.some((pl) => pl.length > round); round++)
        for (const pl of pools) if (pl[round] && !usedG.has(pl[round].sbjt_cd) && got < bk.min + 3) {
          grad.push(asRow(pl[round])); usedG.add(pl[round].sbjt_cd); got += Number(pl[round].credits) || 0;
        }
    }
    for (const g of spec.dept_required_general || []) {
      const c = [...byCode.values()].find((x) => x.name === g.name || x.name.includes(g.name));
      if (c && !usedG.has(c.sbjt_cd)) { grad.push(asRow(c)); usedG.add(c.sbjt_cd); }
    }
    let total = grad.reduce((s, r) => s + r.credits, 0);
    for (const c of byCode.values()) {
      if (total >= (spec.total_credits || 0)) break;
      if (usedG.has(c.sbjt_cd) || !(c.classification || []).includes("교양")) continue;
      grad.push(asRow(c)); usedG.add(c.sbjt_cd); total += Number(c.credits) || 0;
    }
    const transcripts = { empty: [], major: [...reqRows, ...sel], full: [...reqRows, ...sel, ...gyo],
                          graduate: grad };
    const res = {};
    for (const [name, rows] of Object.entries(transcripts)) {
      _gradState.eng = { 0: name === "graduate" };   // 영어강좌: checked only for "graduate"
      const r = _gradAuditBlock(spec, track, rows, required, entry, 0, ruleset, areaCodes, codeEquiv);
      res[name] = { ok: r.ok, figures: [...r.node.querySelectorAll(".gc-num")].map((n) => n.textContent) };
    }
    out[ie.file] = { track: track.key, ...res };
  }
  return out;
}
"""


class GraduationAuditGoldenTests(WebTestCase):
    PAGE_HASH = "#grad"

    def _audit(self) -> dict:
        def steps(page):
            page.wait_for_function("() => typeof _gradAuditBlock === 'function'")
            return page.evaluate(AUDIT_ALL)
        return self._run(steps, goto=self.base, wait_until="networkidle")

    def test_audit_matches_the_golden_snapshot(self) -> None:
        result = self._audit()
        self.assertGreater(len(result), 100)
        # invariants that hold whatever the snapshot says
        for file, r in result.items():
            with self.subTest(spec=file):
                self.assertNotEqual(r, "unloadable")
                self.assertFalse(r["empty"]["ok"], "an empty transcript cannot graduate")
        if os.environ.get("UPDATE_GOLDEN") == "1" or not GOLDEN.exists():
            GOLDEN.parent.mkdir(exist_ok=True)
            GOLDEN.write_text(json.dumps(result, ensure_ascii=False, indent=1, sort_keys=True) + "\n",
                              encoding="utf-8")
            self.skipTest(f"wrote {GOLDEN.name} ({len(result)} specs)")
        golden = json.loads(GOLDEN.read_text(encoding="utf-8"))
        changed = sorted(f for f in set(golden) | set(result) if golden.get(f) != result.get(f))
        self.assertEqual(changed, [], f"audit output changed for {len(changed)} spec(s); "
                                      "review, then UPDATE_GOLDEN=1 to accept")


if __name__ == "__main__":
    unittest.main()
