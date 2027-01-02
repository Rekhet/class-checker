from __future__ import annotations

import unittest

from _harness import WebTestCase


YEAR = "2026"
TERM = "U000200002U000300001"


class UIFiltersRedesignTests(WebTestCase):
    def test_layout_header_sem_sheet_tabs_and_quick_toggles(self) -> None:
        def steps(page):
            page.wait_for_function("() => document.querySelector('#semToggle')?.options.length > 0")
            # Semester selector lives in header.topbar, not inside #ttSheets
            self.assertEqual(page.locator("header.topbar #semToggle").count(), 1)
            self.assertEqual(page.locator("#ttSheets .sem-toggle").count(), 0)
            # Sheet tabs live inside the right timetable panel, not above .tt-cols
            self.assertEqual(page.locator(".panel.timetable > #ttSheets").count(), 1)
            # 5 quick toggles live under #searchForm; #timedOnly lives on the search-results meta row
            self.assertFalse(page.evaluate("() => document.querySelector('#advFilters').classList.contains('open')"))
            for sel in ("#timedOnly", "#emptyOnly", "#seatsOnly", "#englishOnly", "#switchableOnly", "#cancelOnly"):
                self.assertTrue(page.locator(sel).is_visible(), f"{sel} should be visible when collapsed")
            self.assertEqual(page.locator(".quick-checks #timedOnly").count(), 0)
            self.assertEqual(page.locator(".quick-checks input[type=checkbox]").count(), 5)
            self.assertEqual(page.locator("#resultsPane .result-meta-row #timedOnly").count(), 1)
            self.assertEqual(page.locator("#timedQuick").count(), 0)
            self.assertEqual(page.locator(".seat-note").count(), 0)
            # Switching to another tab hides topbarMeta; clicking 시간표 returns cleanly without #timetable and scrolls to top
            page.evaluate("() => { location.hash = 'explore'; }")
            page.wait_for_function("() => document.querySelector('#topbarMeta').hidden === true")
            page.locator("#topnav .nav-link[data-page='timetable']").click()
            page.wait_for_function("() => document.querySelector('#topbarMeta').hidden === false")
            self.assertEqual(page.evaluate("() => location.hash"), "")
            # Clicking 시간표 while scrolled down returns to top without adding #timetable
            page.evaluate("() => window.scrollTo(0, 300)")
            page.locator("#topnav .nav-link[data-page='timetable']").click()
            self.assertEqual(page.evaluate("() => window.scrollY"), 0)
            self.assertEqual(page.evaluate("() => location.hash"), "")
            # Visiting bare #timetable strips the hash cleanly
            page.evaluate("() => { location.hash = 'timetable'; }")
            page.wait_for_function("() => location.hash === ''")

            # Desktop fixed-height frame: search & timetable match heights and stay fixed across search/filter/add
            page.set_viewport_size({"width": 1366, "height": 860})
            h0 = page.evaluate("""() => ({
              s: Math.round(document.querySelector('.panel.search').getBoundingClientRect().height),
              t: Math.round(document.querySelector('.panel.timetable').getBoundingClientRect().height),
            })""")
            self.assertEqual(h0["s"], h0["t"])
            page.fill("#name", "수학")
            page.click("#searchForm button[type=submit]")
            page.wait_for_function("() => document.querySelectorAll('#results > li').length > 2")
            page.locator("#results > li").first.locator(".radd").click()
            page.click("#filterToggle")
            page.wait_for_function("() => getComputedStyle(document.querySelector('#advFilters')).maxHeight === 'none'")
            h1 = page.evaluate("""() => ({
              s: Math.round(document.querySelector('.panel.search').getBoundingClientRect().height),
              t: Math.round(document.querySelector('.panel.timetable').getBoundingClientRect().height),
            })""")
            self.assertEqual(h1, h0)

        self._run(steps, goto=self.base)

    def test_chip_orders_levels_grades_and_grading(self) -> None:
        def steps(page):
            page.wait_for_function("() => document.querySelectorAll('#typeChips .chip-tog').length >= 8")
            types = page.eval_on_selector_all("#typeChips .chip-tog", "ns => ns.map(n => n.textContent.trim())")
            self.assertEqual(
                types[:8],
                ["전필", "전선", "교양", "교직", "일선", "공통", "학석사통합", "논문"],
            )
            levels = page.eval_on_selector_all("#levelChips .chip-tog", "ns => ns.map(n => n.textContent.trim())")
            self.assertEqual(levels, ["학사", "대학원"])
            # 대학원 matches 석사, 박사, 석박사통합, 대학원; not 학사
            grad_check = page.evaluate("""() => ({
              ms: matchRow({ classification: ['석사'] }, { levels: ['대학원'] }),
              phd: matchRow({ classification: ['박사'] }, { levels: ['대학원'] }),
              comb: matchRow({ classification: ['석박사통합'] }, { levels: ['대학원'] }),
              grad: matchRow({ classification: ['대학원'] }, { levels: ['대학원'] }),
              ug: matchRow({ classification: ['학사'] }, { levels: ['대학원'] }),
            })""")
            self.assertEqual(grad_check, {"ms": True, "phd": True, "comb": True, "grad": True, "ug": False})

            grades = page.eval_on_selector_all("#gradeChips .chip-tog", "ns => ns.map(n => n.textContent.trim())")
            self.assertNotIn("전학년 All-yr", grades)
            self.assertNotIn("0", grades)
            self.assertEqual(grades, ["1학년", "2학년", "3학년", "4학년", "5학년 +"])

            gradings = page.eval_on_selector_all("#gradingChips .chip-tog", "ns => ns.map(n => n.textContent.trim())")
            self.assertIn("S+/S/U", gradings)

            # Old #period and #day selects are gone; #dayChips has 7 multi-select chips
            self.assertEqual(page.locator("#period").count(), 0)
            self.assertEqual(page.locator("select#day").count(), 0)
            days = page.eval_on_selector_all("#dayChips .chip-tog", "ns => ns.map(n => n.textContent.trim())")
            self.assertEqual(days, ["월", "화", "수", "목", "금", "토", "일"])

        self._run(steps, goto=self.base)

    def test_multi_day_and_time_grid_modal_filtering_and_share_link(self) -> None:
        def steps(page):
            page.wait_for_function("() => document.querySelector('#term')?.options.length > 1")
            page.click("#filterToggle")
            page.wait_for_function("() => getComputedStyle(document.querySelector('#advFilters')).maxHeight === 'none'")
            page.select_option("#year", YEAR)
            page.select_option("#term", TERM)

            # Multi-select 월 + 수
            page.locator("#dayChips .chip-tog", has_text="월").click()
            page.locator("#dayChips .chip-tog", has_text="수").click()
            self.assertEqual(page.evaluate("() => currentFilters().days"), [0, 2])

            # Open time-grid modal and select Mon 09:00-10:00 (two 30-min cells: 540, 570)
            page.click("#timeFilterBtn")
            page.wait_for_selector("#timeModal:not(.hidden)")
            page.locator("#timeModal .tg-cell[data-key='0:540']").dispatch_event("pointerdown", {"button": 0})
            page.evaluate("() => window.dispatchEvent(new PointerEvent('pointerup'))")
            page.locator("#timeModal .tg-cell[data-key='0:570']").dispatch_event("pointerdown", {"button": 0})
            page.evaluate("() => window.dispatchEvent(new PointerEvent('pointerup'))")
            self.assertIn("월 09:00~10:00", page.text_content("#tgSummary"))
            page.click("#timeModalApply")
            page.wait_for_selector("#timeModal", state="hidden")
            self.assertIn("월 09:00~10:00", page.text_content("#timeFilterBtn"))

            # Verify matchRow semantics for overlap vs fit
            slot_check = page.evaluate("""() => {
              const monWed = { slots: [
                { day_index: 0, start_time: '09:00', end_time: '10:00' },
                { day_index: 2, start_time: '09:00', end_time: '10:00' },
              ]};
              const monOnly = { slots: [
                { day_index: 0, start_time: '09:00', end_time: '10:00' },
              ]};
              const iv = [{ day: 0, a: 540, b: 600 }];
              return {
                overlapMonWed: matchRow(monWed, { timeSlots: iv, timeMode: 'overlap' }),
                fitMonWed: matchRow(monWed, { timeSlots: iv, timeMode: 'fit' }),
                fitMonOnly: matchRow(monOnly, { timeSlots: iv, timeMode: 'fit' }),
              };
            }""")
            self.assertEqual(slot_check, {"overlapMonWed": True, "fitMonWed": False, "fitMonOnly": True})

            # Submit search: auto-collapses #advFilters and shows summary, then verify share link round-trip
            page.click("#searchForm button[type=submit]")
            page.wait_for_function("() => /건 검색됨/.test(document.querySelector('#resultCount')?.textContent)")
            self.assertFalse(page.evaluate("() => document.querySelector('#advFilters').classList.contains('open')"))
            self.assertEqual(page.get_attribute("#filterToggle", "aria-expanded"), "false")
            self.assertTrue(page.locator("#filterSummary").is_visible())
            count = page.text_content("#resultCount")
            link = page.evaluate("() => searchHash(lastFilters)")
            self.assertIn("day=0%2C2", link)
            self.assertIn("ts=0%3A540-600", link)

            page.goto("about:blank")
            page.goto(self.base + link, wait_until="domcontentloaded")
            page.wait_for_function("() => /건 검색됨/.test(document.querySelector('#resultCount')?.textContent)")
            self.assertEqual(page.text_content("#resultCount"), count)
            self.assertEqual(page.evaluate("() => currentFilters().days"), [0, 2])
            self.assertEqual(
                page.evaluate("() => currentFilters().timeSlots"),
                [{"day": 0, "a": 540, "b": 600}],
            )

            # Clear time filter
            page.click("#timeFilterClear")
            self.assertEqual(page.evaluate("() => currentFilters().timeSlots"), [])
            self.assertEqual(page.text_content("#timeFilterBtn"), "시간 설정")

        self._run(steps, goto=self.base)

    def test_delete_sheet_confirm_modal_and_grad_gyo_rules(self) -> None:
        def steps(page):
            page.wait_for_function("() => typeof _gradAuditBlock === 'function' && document.querySelector('#ttSheets .tt-sheet.active')")
            # 1) Dedicated delete-sheet confirm modal: cancel preserves sheet, confirm removes it
            page.click("#ttSheets .tt-sheet.active .sheet-x")
            page.wait_for_selector("#confirmModal:not(.hidden) .confirm-ok")
            page.click("#confirmModal .confirm-cancel")
            page.wait_for_selector("#confirmModal", state="hidden")
            self.assertEqual(page.locator("#ttSheets .tt-sheet.active").count(), 1)
            page.click("#ttSheets .tt-sheet.active .sheet-x")
            page.wait_for_selector("#confirmModal:not(.hidden) .confirm-ok")
            page.click("#confirmModal .confirm-ok")
            page.wait_for_selector("#confirmModal", state="hidden")
            page.wait_for_function("() => document.querySelectorAll('#ttSheets .tt-sheet.active').length === 0")

            # 2) Grad gyo engine verification: 2024 soc legacy_world (E11.174), 4 areas, PE/seminar/computing not unset, English & writing checklists
            res = page.evaluate("""async () => {
              const ac = await _loadAreaCodes();
              const ce = await _loadCodeEquiv();
              const socSpec = await _loadGradSpec('socio_2023_2024.json');
              const socGyo = await _loadGyo('soc_2022');
              const ieGyo = await _loadGyo('eng_ie_2025');
              const humSpec = await _loadGradSpec('englit_2026.json');
              const humGyo = await _loadGyo('hum_2025');

              const rowsSoc = [
                { name: '죽음의 과학적 이해', sbjt_cd: 'E11.174', credits: 3, cls: ['학사', '교양'], dept: '', college: '' },
                { name: '신입생세미나', sbjt_cd: '053.001', credits: 1, cls: ['학사', '교양'], dept: '', college: '' },
                { name: '골프초급', sbjt_cd: '051.022', credits: 1, cls: ['학사', '교양'], dept: '', college: '' },
                { name: '컴퓨팅 핵심: 컴퓨터로 생각하기', sbjt_cd: 'F37.204', credits: 3, cls: ['학사', '교양'], dept: '', college: '' },
                { name: '대학 글쓰기 1', sbjt_cd: 'F11.101', credits: 2, cls: ['학사', '교양'], dept: '', college: '' },
                { name: '대학영어 1', sbjt_cd: 'F21.101', credits: 3, cls: ['학사', '교양'], dept: '', college: '' },
              ];
              const rSoc = _gradAuditBlock(socSpec, socSpec.tracks[0], rowsSoc, [], { type: 'main', major: '사회학과', year: '2024' }, 0, socGyo, ac, ce);
              const socText = rSoc.node.textContent;
              const unsetCount = rSoc.node.querySelectorAll('.gy-area.unset').length;

              const rowsHum = [
                { name: '고급영어: 문학', sbjt_cd: 'F21.301', credits: 3, cls: ['학사', '교양'], dept: '', college: '' },
                { name: '중급프랑스어 1', sbjt_cd: 'F26.201', credits: 3, cls: ['학사', '교양'], dept: '', college: '' },
              ];
              const rHum = _gradAuditBlock(humSpec, humSpec.tracks[0], rowsHum, [], { type: 'main', major: '영어영문학과', year: '2026' }, 0, humGyo, ac, ce);
              const humText = rHum.node.textContent;

              const ieSpec = await _loadGradSpec('ie_2026.json');
              const rIe = _gradAuditBlock(ieSpec, ieSpec.tracks[0], [], [], { type: 'main', major: '산업공학과', year: '2026' }, 0, ieGyo, ac, ce);
              const ieText = rIe.node.textContent;

              // HST: 식품영양학과 인체생리학(352.216) recognized as 전공선택, 공학개론(400.013) + manual 과학기술의학 2 (code:null) counted ONLY as 전필 (NOT double-counted in 전선!)
              const hstSpec = await _loadGradSpec('hst.json');
              const rowsHst = [
                { name: '기계공학개론', sbjt_cd: '400.013', credits: 3, cls: ['학사', '전선'], dept: '기계공학부', college: '공과대학' },
                { name: '인체생리학', sbjt_cd: '352.216', credits: 3, cls: ['학사', '전선'], dept: '식품영양학과', college: '생활과학대학' },
                { name: '과학기술의학 2', sbjt_cd: 'Mmanual1', credits: 3, cls: [], dept: '', college: '' },
              ];
              const rHst = _gradAuditBlock(hstSpec, hstSpec.tracks[0], rowsHst, [], { type: 'union', major: '과학기술의학연합전공', year: '2026' }, 0, null, ac, ce);
              const hstNums = [...rHst.node.querySelectorAll('.gc-num')].map((n) => n.textContent);
              const hstText = rHst.node.textContent;
              const hstFold = rHst.node.querySelector('.grad-fold')?.textContent || '';

              // Credit-only false-pass checks + college- & batch-specific writing/foreign rules
              // 1) Writing: 대학 글쓰기 1 (2cr) + 말하기와 토론 (3cr) = 5cr >= 4cr WITHOUT 대학 글쓰기 2 -> NOT .ok (.partial!)
              const rowsWritePartial = [
                { name: '대학 글쓰기 1', sbjt_cd: 'F11.101', credits: 2, cls: ['학사', '교양'], dept: '학부대학' },
                { name: '말하기와 토론', sbjt_cd: 'F12.102', credits: 3, cls: ['학사', '교양'], dept: '학부대학' },
                ...Array.from({ length: 12 }, (_, idx) => ({
                  name: `일반교양${idx}`, sbjt_cd: `E11.10${idx}`, credits: 3, cls: ['학사', '교양'], dept: '학부대학',
                })),
              ];
              const rWritePartial = _gradAuditBlock(socSpec, socSpec.tracks[0], rowsWritePartial, [], { type: 'main', major: '경제학부', year: '2024' }, 0, socGyo, ac, ce);
              const writeCard = [...rWritePartial.node.querySelectorAll('.grad-card')].find((n) => n.textContent.includes('사고와 표현'));
              const gyoCard = [...rWritePartial.node.querySelectorAll('.grad-card')].find((n) => n.textContent.includes('교양 학점'));

              // 2) 인문대: 대학영어 1 alone (3cr) + 9cr 2nd lang (12cr total) -> foreign card NOT .ok (.partial, needs next tier)
              const rowsHumEng1 = [
                { name: '대학영어 1', sbjt_cd: 'F21.101', credits: 3, cls: ['학사', '교양'], dept: '학부대학' },
                { name: '중급프랑스어 1', sbjt_cd: 'F22.201', credits: 3, cls: ['학사', '교양'], dept: '학부대학' },
                { name: '초급독일어 1', sbjt_cd: 'F24.101', credits: 3, cls: ['학사', '교양'], dept: '학부대학' },
                { name: '초급스페인어 1', sbjt_cd: 'F25.101', credits: 3, cls: ['학사', '교양'], dept: '학부대학' },
              ];
              const rHumEng1 = _gradAuditBlock(humSpec, humSpec.tracks[0], rowsHumEng1, [], { type: 'main', major: '국어국문학과', year: '2026' }, 0, humGyo, ac, ce);
              const humEng1Foreign = [...rHumEng1.node.querySelectorAll('.grad-card')].find((n) => n.textContent.includes('외국어'));

              // 3) 사회대(2024): 대학영어 1 (3cr) + 프랑스어 (3cr) = 6cr -> foreign card IS .ok (no 2-tier progression!)
              const rowsSocForeignOk = [
                { name: '대학영어 1', sbjt_cd: 'F21.101', credits: 3, cls: ['학사', '교양'], dept: '학부대학' },
                { name: '초급프랑스어 1', sbjt_cd: 'F22.101', credits: 3, cls: ['학사', '교양'], dept: '학부대학' },
              ];
              const rSocForeignOk = _gradAuditBlock(socSpec, socSpec.tracks[0], rowsSocForeignOk, [], { type: 'main', major: '경제학부', year: '2024' }, 0, socGyo, ac, ce);
              const socForeignOkCard = [...rSocForeignOk.node.querySelectorAll('.grad-card')].find((n) => n.textContent.includes('외국어'));

              // 4) 생활대 2025 vs 2026: TEPS cutoff switches 800/452 (2025) -> 900/525 (2026)
              const consSpec = await _loadGradSpec('consumer_2026.json');
              const consGyo = await _loadGyo(consSpec.general);
              const rCons25 = _gradAuditBlock(consSpec, consSpec.tracks[0], [], [], { type: 'main', major: '소비자학전공', year: '2025' }, 0, consGyo, ac, ce);
              const rCons26 = _gradAuditBlock(consSpec, consSpec.tracks[0], [], [], { type: 'main', major: '소비자학전공', year: '2026' }, 0, consGyo, ac, ce);

              // 5) 수의예과: 2 non-English foreign courses (6cr) -> .partial; English + 1 foreign -> .ok
              const vetSpec = await _loadGradSpec('vet_2026.json');
              const vetGyo = await _loadGyo(vetSpec.general);
              const rVetNoEng = _gradAuditBlock(vetSpec, vetSpec.tracks[0], [
                { name: '초급프랑스어 1', sbjt_cd: 'F22.101', credits: 3, cls: ['학사', '교양'], dept: '학부대학' },
                { name: '초급독일어 1', sbjt_cd: 'F24.101', credits: 3, cls: ['학사', '교양'], dept: '학부대학' },
              ], [], { type: 'main', major: '수의예과', year: '2026' }, 0, vetGyo, ac, ce);
              const vetNoEngCard = [...rVetNoEng.node.querySelectorAll('.grad-card')].find((n) => n.textContent.includes('외국어'));

              // 6) 사범대 수학교육과: 대학 글쓰기 1 + 수학 논리 및 논술(M1867.000500) 대체 -> writing card IS .ok (2/2학점)
              const mathEduSpec = await _loadGradSpec('mathedu2_2026.json');
              const mathEduGyo = await _loadGyo(mathEduSpec.general);
              const rMathEduSub = _gradAuditBlock(mathEduSpec, mathEduSpec.tracks[0], [
                { name: '대학 글쓰기 1', sbjt_cd: 'F11.101', credits: 2, cls: ['학사', '교양'], dept: '학부대학' },
                { name: '수학 논리 및 논술', sbjt_cd: 'M1867.000500', credits: 3, cls: ['학사', '전선'], dept: '수학교육과' },
              ], [], { type: 'main', major: '수학교육과', year: '2026' }, 0, mathEduGyo, ac, ce);
              const mathEduWriteCard = [...rMathEduSub.node.querySelectorAll('.grad-card')].find((n) => n.textContent.includes('글쓰기와 말하기'));

              // 7) Graduate course recognition rules (Working/regulation/REPORT.md):
              //    - 경제학부(2024학번): 2학년(2025) 제외, 3학년(2026-1) 9학점 → 학기당 6학점 상한 + 박사 표기 불가, 4학년(2027-1) 6학점 → 누적 12학점
              const econGradRows = [
                { name: '대학원미시(2학년)', sbjt_cd: '212.500', credits: 3, cls: ['석박사통합', '전필'], dept: '경제학부', year: '2025', term: 'U000200001U000300001' },
                { name: '미시경제이론', sbjt_cd: '212.501', credits: 3, cls: ['석박사통합', '전필'], dept: '경제학부', year: '2026', term: 'U000200001U000300001' },
                { name: '거시경제이론', sbjt_cd: '212.502', credits: 3, cls: ['석박사통합', '전선'], dept: '경제학부', year: '2026', term: 'U000200001U000300001' },
                { name: '계량경제이론', sbjt_cd: '212.503', credits: 3, cls: ['석사', '전선'], dept: '경제학부', year: '2026', term: 'U000200001U000300001' },
                { name: '박사전용특강', sbjt_cd: '212.799', credits: 3, cls: ['박사', '전선'], dept: '경제학부', year: '2026', term: 'U000200001U000300001' },
                { name: '고급금융경제', sbjt_cd: '212.601', credits: 3, cls: ['석박사통합', '전선'], dept: '경제학부', year: '2027', term: 'U000200001U000300001' },
                { name: '고급국제경제', sbjt_cd: '212.602', credits: 3, cls: ['석박사통합', '전선'], dept: '경제학부', year: '2027', term: 'U000200001U000300001' },
              ];
              const econSpec = await _loadGradSpec('econ_2023_2024.json');
              const rEconGrad = _gradAuditBlock(econSpec, econSpec.tracks[0], econGradRows, [], { type: 'main', major: '경제학부', year: '2024' }, 0, socGyo, ac, ce);
              const econGradText = rEconGrad.node.textContent;

              //    - 화학부: 심화 6학점 vs 병행 3학점, S/U 제외
              const chemSpec = await _loadGradSpec('chem_2026.json');
              const chemGyo = await _loadGyo(chemSpec.general);
              const chemRows = [
                { name: '고급유기화학', sbjt_cd: '303.501', credits: 3, cls: ['석박사통합', '전선'], dept: '화학부', year: '2027', term: 'U000200001U000300001', grading: 'A~F' },
                { name: '고급무기화학', sbjt_cd: '303.502', credits: 3, cls: ['석박사통합', '전선'], dept: '화학부', year: '2027', term: 'U000200001U000300001', grading: 'A~F' },
                { name: '고급물리화학', sbjt_cd: '303.503', credits: 3, cls: ['석박사통합', '전선'], dept: '화학부', year: '2027', term: 'U000200001U000300001', grading: 'A~F' },
                { name: '화학세미나SU', sbjt_cd: '303.599', credits: 3, cls: ['석박사통합', '전선'], dept: '화학부', year: '2027', term: 'U000200001U000300001', grading: 'S/U' },
              ];
              const rChemSingle = _gradAuditBlock(chemSpec, chemSpec.tracks.find((t) => t.key === 'single'), chemRows, [], { type: 'main', major: '화학부', year: '2025' }, 0, chemGyo, ac, ce);
              const rChemMulti = _gradAuditBlock(chemSpec, chemSpec.tracks.find((t) => t.key === 'multi'), chemRows, [], { type: 'main', major: '화학부', year: '2025' }, 0, chemGyo, ac, ce);

              //    - 화학생물공학부: 지정 5과목(458.501 이동현상)만 인정, 외 제외
              const cbeSpec = await _loadGradSpec('cbe_2026.json');
              const cbeGyo = await _loadGyo(cbeSpec.general);
              const rCbeGrad = _gradAuditBlock(cbeSpec, cbeSpec.tracks[0], [
                { name: '이동현상', sbjt_cd: '458.501', credits: 3, cls: ['석박사통합', '전선'], dept: '화학생물공학부', year: '2027', term: 'U000200001U000300001' },
                { name: '비지정대학원과목', sbjt_cd: '458.999', credits: 3, cls: ['석박사통합', '전선'], dept: '화학생물공학부', year: '2027', term: 'U000200001U000300001' },
              ], [], { type: 'main', major: '화학생물공학부', year: '2025' }, 0, cbeGyo, ac, ce);

              //    - 식물생산과학부(작물생명과학): 4학년만 허용 (3학년 제외)
              const plantSpec = await _loadGradSpec('plantsci_2026.json');
              const plantGyo = await _loadGyo(plantSpec.general);
              const rPlant3 = _gradAuditBlock(plantSpec, plantSpec.tracks[0], [
                { name: '작물생리특론', sbjt_cd: '500.501', credits: 3, cls: ['석박사통합', '전선'], dept: '식물생산과학부', year: '2027', term: 'U000200001U000300001' },
              ], [], { type: 'main', major: '식물생산과학부', year: '2025' }, 0, plantGyo, ac, ce);

              //    - 경영학과: 복수전공 불인정 (주전공만 인정)
              const bizSpec = await _loadGradSpec('biz_2026.json');
              const rBizDouble = _gradAuditBlock(bizSpec, bizSpec.tracks.find((t) => t.key === 'double'), [
                { name: '고급재무론', sbjt_cd: '252.501', credits: 3, cls: ['석박사통합', '전선'], dept: '경영학과', year: '2027', term: 'U000200001U000300001' },
              ], [], { type: 'double', major: '경영학과', year: '2025' }, 0, null, ac, ce);

              //    - 통계학과: 데사원 지정 대학원 과목(M3224.000400) 3학년 타과 전선 인정
              const statSpec = await _loadGradSpec('stat_2026.json');
              const statGyo = await _loadGyo(statSpec.general);
              const rStatGrad = _gradAuditBlock(statSpec, statSpec.tracks[0], [
                { name: '머신러닝 및 딥러닝 1', sbjt_cd: 'M3224.000400', credits: 3, cls: ['석박사통합', '전선'], dept: '데이터사이언스학과', year: '2027', term: 'U000200001U000300001' },
              ], [], { type: 'main', major: '통계학과', year: '2025' }, 0, statGyo, ac, ce);

              return {
                socHas4Areas: socText.includes('1/4영역'),
                socSciMet: socText.includes('자연과 기술·생명과 환경') && socText.includes('3 / 3학점'),
                socLegacyDual: socText.includes('입학기준: 학문의 세계 · 생명과 환경') && socText.includes('현행: 지성의 확장 · 지식의 탐구'),
                socPeDual: socText.includes('입학기준: 선택교양 · 체육') && socText.includes('현행: 지성의 확장 · 예술과 체육(체육)'),
                socCompDual: socText.includes('입학기준: 학문의 기초 · 컴퓨터와 정보 활용'),
                socUnsetCount: unsetCount,
                socUsesTeps900: socText.includes('TEPS 900점(New 525점)') && !socText.includes('다음 단계(대학영어 2·고급영어)'),
                humAdvEngOk: humText.includes('고급영어 배치 기준 충족'),
                humJungOk: humText.includes('제2외국어 중급 이상 1/1과목'),
                ieHasTalk: ieText.includes('말하기와 토론 (3학점)'),
                writePartialNotOk: !!writeCard && !writeCard.classList.contains('ok') && writeCard.classList.contains('partial') && writeCard.textContent.includes('필수 과목 미충족 (1/2)'),
                gyoPartialNotOk: !!gyoCard && !gyoCard.classList.contains('ok') && gyoCard.classList.contains('partial'),
                humEng1NeedsNext: !!humEng1Foreign && !humEng1Foreign.classList.contains('ok') && humEng1Foreign.classList.contains('partial') && rHumEng1.node.textContent.includes('다음 단계(대학영어 2·고급영어)'),
                socForeignEng1Ok: !!socForeignOkCard && socForeignOkCard.classList.contains('ok'),
                cons25Cutoff800: rCons25.node.textContent.includes('TEPS 800점(New 452점)'),
                cons26Cutoff900: rCons26.node.textContent.includes('TEPS 900점(New 525점)'),
                vetNoEngPartial: !!vetNoEngCard && !vetNoEngCard.classList.contains('ok') && vetNoEngCard.classList.contains('partial'),
                mathEduSubOk: !!mathEduWriteCard && mathEduWriteCard.classList.contains('ok') && rMathEduSub.node.textContent.includes('수학 논리 및 논술 대체'),
                econGrad12CrAndGuards: econGradText.includes('대학원 과목 전공선택: 12학점 반영')
                  && econGradText.includes('1·2학년 수강분')
                  && econGradText.includes('학기당 6학점 상한 초과분 3학점 제외')
                  && econGradText.includes("'박사' 과정 표기 과목"),
                chemGradCapsAndAF: rChemSingle.node.textContent.includes('대학원 과목 전공선택: 6학점 반영')
                  && rChemSingle.node.textContent.includes('A~F 평가 이론 과목만')
                  && rChemMulti.node.textContent.includes('대학원 과목 전공선택: 3학점 반영'),
                cbeOnly5Allowed: rCbeGrad.node.textContent.includes('대학원 과목 전공선택: 3학점 반영')
                  && rCbeGrad.node.textContent.includes('지정 대학원 인정 과목(5과목) 외'),
                plantRequires4thYr: rPlant3.node.textContent.includes('4학년 이상만 인정'),
                bizDoubleBlocked: rBizDouble.node.textContent.includes('주전공 학생만 대학원 과목 전선 인정'),
                statDsGradRecog: rStatGrad.node.textContent.includes('전공선택인정: 3학점 반영'),
                hstNums,
                hstHasAll6Req: hstText.includes('전공필수 (2/6과목 · 18학점)')
                  && hstText.includes('과학기술의학 1') && hstText.includes('과학기술의학 2')
                  && hstText.includes('과학기술의학 연구과정 1') && hstText.includes('과학기술의학 연구과정 2'),
                hstFoldHasPhysio: hstFold.includes('인체생리학'),
                hstFoldExcludesIntroEng: !hstFold.includes('기계공학개론') && !hstFold.includes('과학기술의학 2'),
              };
            }""")
            self.assertEqual(res, {
                "socHas4Areas": True,
                "socSciMet": True,
                "socLegacyDual": True,
                "socPeDual": True,
                "socCompDual": True,
                "socUnsetCount": 0,
                "socUsesTeps900": True,
                "humAdvEngOk": True,
                "humJungOk": True,
                "ieHasTalk": True,
                "writePartialNotOk": True,
                "gyoPartialNotOk": True,
                "humEng1NeedsNext": True,
                "socForeignEng1Ok": True,
                "cons25Cutoff800": True,
                "cons26Cutoff900": True,
                "vetNoEngPartial": True,
                "mathEduSubOk": True,
                "econGrad12CrAndGuards": True,
                "chemGradCapsAndAF": True,
                "cbeOnly5Allowed": True,
                "plantRequires4thYr": True,
                "bizDoubleBlocked": True,
                "statDsGradRecog": True,
                "hstNums": ["9 / 39학점", "2 / 6과목", "3 / 21학점"],
                "hstHasAll6Req": True,
                "hstFoldHasPhysio": True,
                "hstFoldExcludesIntroEng": True,
            })

            # Multi-slot course block highlight: hovering or focusing one slot highlights ALL slots of the same course
            page.evaluate("""() => {
              addToTT({
                year: '2027', term: 'U000200001U000300001', sbjt_cd: 'MULTI.101', lt_no: '001',
                name: '분할강의 테스트', professor: '홍길동', credits: 3,
                slots: [
                  { day_index: 0, start_time: '10:00', end_time: '11:15' },
                  { day_index: 2, start_time: '10:00', end_time: '11:15' },
                  { day_index: 4, start_time: '10:00', end_time: '11:15' },
                ],
              });
              flushUI();
            }""")
            blocks = page.locator("#ttGrid .ttx-block[data-course-key*='MULTI.101']")
            self.assertEqual(blocks.count(), 3)
            blocks.nth(0).hover()
            self.assertEqual(page.locator("#ttGrid .ttx-block.is-hover").count(), 3)
            page.mouse.move(1, 1)
            self.assertEqual(page.locator("#ttGrid .ttx-block.is-hover").count(), 0)
            blocks.nth(1).focus()
            self.assertEqual(page.locator("#ttGrid .ttx-block.is-focus").count(), 3)
            blocks.nth(1).evaluate("el => el.blur()")
            self.assertEqual(page.locator("#ttGrid .ttx-block.is-focus").count(), 0)

            # 2027학번 placeholder in graduation selector: selectable, defaults to 2026, renders blank when chosen
            page.evaluate("() => { location.hash = 'grad'; }")
            page.wait_for_selector("#gradMajorList .gm-major")
            page.select_option("#gradMajorList .gm-major", "컴퓨터공학부")
            page.wait_for_function("() => document.querySelectorAll('#gradBody .grad-block').length === 1")
            year_opts = page.eval_on_selector_all("#gradMajorList .gm-year option", "ns => ns.map(n => n.value)")
            self.assertIn("2027", year_opts)
            self.assertEqual(page.locator("#gradMajorList .gm-year").input_value(), "2026")
            page.select_option("#gradMajorList .gm-year", "2027")
            page.wait_for_function("() => document.querySelector('#gradBody').children.length === 0")
            self.assertEqual((page.text_content("#gradBody") or "").strip(), "")
            self.assertEqual(page.get_attribute("#gradMajorList .gm-mark", "aria-label"), "미판정")
            page.reload(wait_until="domcontentloaded")
            page.wait_for_selector("#gradMajorList .gm-year")
            self.assertEqual(page.locator("#gradMajorList .gm-year").input_value(), "2027")
            self.assertEqual(page.locator("#gradBody > *").count(), 0)

        self._run(steps, goto=self.base)


if __name__ == "__main__":
    unittest.main()
