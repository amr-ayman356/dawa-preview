/* دليل الدوا — client-side search over the Egyptian drug dataset. No network calls after load. */
(function () {
  'use strict';

  var view = document.getElementById('view');
  var qInput = document.getElementById('q');
  var qClear = document.getElementById('qclear');

  var S = {
    ready: false,
    error: false,
    rows: [],
    dict: { sci: [], mfr: [], cls: [], route: [] },
    forms: {},
    asOf: '',
    src: '',
    nEn: [], nAr: [], nSci: [], nBrand: [],
    molGroups: new Map(),
    filt: { mols: [], pmin: null, pmax: null },
    filtQ: null,
    filtOpen: null,
    pHits: [],
    famGroups: new Map(),
    sort: 'price',
    sciNorm: [],       // [{i, n, count}] for ingredient suggestions
    renderToken: 0
  };

  var MAX_ROWS = 80;
  var GROUP_CAP = 12;

  /* ---------- text helpers ---------- */

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function norm(s) {
    if (!s) return '';
    s = String(s).toLowerCase();
    s = s.replace(/[\u064B-\u0652\u0670\u0640\u06D6-\u06ED]/g, '');
    s = s.replace(/[\u0660-\u0669\u06F0-\u06F9]/g, function (c) {
      var n = c.charCodeAt(0);
      return String(n >= 0x06F0 ? n - 0x06F0 : n - 0x0660);
    });
    s = s.replace(/[\u0623\u0625\u0622\u0671]/g, '\u0627')
      .replace(/\u0649/g, '\u064A')
      .replace(/\u0626/g, '\u064A')
      .replace(/\u0624/g, '\u0648')
      .replace(/\u0629/g, '\u0647');
    s = s.replace(/[^\p{L}\p{N}]+/gu, ' ');
    return s.trim().replace(/\s+/g, ' ');
  }

  function qTokens(q) {
    return norm(q).split(' ').filter(Boolean).map(function (t) {
      return t.replace(/^\u0627\u0644(?=..+$)/, '');
    });
  }

  function shortSci(s, cap) {
    if (!s) return '';
    cap = cap || 38;
    var txt = s.replace(/\s*\+\s*/g, ' + ');
    if (txt.length <= cap) return txt;
    var cut = txt.slice(0, cap);
    var sp = cut.lastIndexOf(' ');
    if (sp > cap * 0.55) cut = cut.slice(0, sp);
    return cut.replace(/[\s+]+$/, '') + '…';
  }

  function prettySci(s) {
    if (!s) return '';
    return s.split('+').map(function (p) {
      p = p.replace(/\s+/g, ' ').trim();
      p = p.replace(/\(/g, ' (').replace(/\s+/g, ' ').trim();
      return p.toLowerCase().replace(/(^|[\s(\/])([a-z\u00e0-\u00ff])/g, function (m, a, b) {
        return a + b.toUpperCase();
      });
    }).join(' + ');
  }

  function money(n) {
    if (!n && n !== 0) return '—';
    return (Math.round(n * 100) / 100) % 1 === 0 ? String(Math.round(n)) : n.toFixed(2);
  }

  function hasUnitLine(r) {
    return r[11] > 0 && (r[10] > 1 || r[12] === 'مل' || r[12] === 'جم');
  }

  function perUnit(n) {
    if (!n) return '';
    return n < 1 ? n.toFixed(3) : n.toFixed(2);
  }

  function row(i) { return S.rows[i]; }
  function sciOf(r) { return S.dict.sci[r[3]] || ''; }
  function mfrOf(r) { return S.dict.mfr[r[4]] || ''; }
  function clsOf(r) { return S.dict.cls[r[5]] || ''; }
  function routeOf(r) { return S.dict.route[r[6]] || ''; }
  function formLabel(r) { return S.forms[r[8]] || S.forms.other; }
  function prettyCls(s) {
    if (!s) return '';
    return s.split(/[.\/]/).map(function (p) { return p.trim(); }).filter(Boolean)
      .map(function (w) {
        if (w.length <= 5 && w === w.toUpperCase()) return w;
        return w.toLowerCase().replace(/^([a-z])/, function (m) { return m.toUpperCase(); });
      }).join(' ');
  }
  function arName(r) { return r[2] || r[0]; }

  var EDA_URL = 'https://eservices.edaegypt.gov.eg/EDASearch/SearchRegDrugs.aspx';
  var AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  function priceAsOfLabel() {
    var m = /^(\d{4})-(\d{2})/.exec(S.asOf || '');
    if (!m) return S.asOf || '';
    var mi = parseInt(m[2], 10) - 1;
    return AR_MONTHS[mi] ? AR_MONTHS[mi] + ' ' + m[1] : S.asOf;
  }

  /* how old the snapshot is, in months */
  function asOfMonths() {
    var m = /^(\d{4})-(\d{2})/.exec(S.asOf || '');
    if (!m) return null;
    var d = new Date();
    return (d.getFullYear() - parseInt(m[1], 10)) * 12 + (d.getMonth() - (parseInt(m[2], 10) - 1));
  }
  function monthsAr(n) {
    if (n == null || n < 0) return '';
    if (n === 0) return 'الشهر ده';
    if (n === 1) return 'قبل شهر';
    if (n === 2) return 'قبل شهرين';
    if (n <= 10) return 'قبل ' + n + ' شهور';
    return 'قبل ' + n + ' شهر';
  }
  /* last-updated line for the drug being looked at, plus a plain warning when it is old */
  function updLineHtml() {
    var lab = priceAsOfLabel();
    if (!lab) return '';
    var n = asOfMonths();
    var old = n != null && n >= 4;
    return '<div class="dp-upd">' +
      '<span class="k">آخر تحديث للسعر في البيانات</span>' +
      '<span class="v">' + esc(lab) + (n != null ? ' · ' + monthsAr(n) : '') + '</span></div>';
  }

  /* تنبيه واحد بس، على الرئيسية جنب تاريخ البيانات — مش على كل صفحة دوا */
  function homeSnapshotWarn() {
    var n = asOfMonths();
    if (n == null || n < 4) return '';
    return '<div class="dp-old home-old"><b>الأسعار من تحديث ' + esc(priceAsOfLabel()) + ' (' + monthsAr(n) + ').</b> ' +
      'يعني ممكن يكون فيه أدوية اتغير سعرها من ساعتها. راجع السعر المطبوع على العلبة قبل ما تشتري، أو ' +
      edaLink('شوفه في موقع هيئة الدواء') + '.</div>';
  }

  /* بلاغات «السعر غلط؟» بتروح على الـ worker بتاعنا (Cloudflare Worker + D1).
     الرابط بيتحدد قبل النشر. لو فاضي، الزرار مش بيظهر خالص ومفيش أي حاجة بتتبعت. */
  var API_BASE = '';          /* مثال: 'https://dawa-api.channel-x.workers.dev' */
  var REPORT_ENDPOINT = API_BASE ? API_BASE + '/report' : '';
  var COUNT_ENDPOINT = API_BASE ? API_BASE + '/count' : '';
  function repPanelHtml(i) {
    if (!REPORT_ENDPOINT) return '';
    return '<div class="rep" id="rep-' + i + '" hidden>' +
      '<div class="rep-k">السعر اللي شايفه في الصيدلية (ج.م)</div>' +
      '<input class="rep-in num" data-rep-price="' + i + '" inputmode="decimal" placeholder="مثال: 52.5">' +
      '<div class="rep-k">الصيدلية أو المحافظة (اختياري)</div>' +
      '<input class="rep-in" data-rep-ph="' + i + '" maxlength="120" placeholder="مثال: صيدلية في المهندسين">' +
      '<div class="rep-note">اللي بيتبعت: رقم الدواء، السعر اللي ظاهر، السعر اللي كتبته، والصيدلية أو المحافظة لو كتبتها. ' +
      'بنستخدمه بس لمراجعة السعر. مفيش اسم ولا رقم تواصل ولا حساب.</div>' +
      '<button type="button" class="rep-btn" data-repsend="' + i + '">إرسال البلاغ</button>' +
      '<div class="rep-msg" aria-live="polite"></div>' +
      '<div class="rep-note">البلاغ بيراجع يدوي، ومش بيغيّر السعر في التطبيق لوحده.</div>' +
      '</div>';
  }
  function sendReport(i) {
    var box = document.getElementById('rep-' + i);
    if (!box || !REPORT_ENDPOINT) return;
    var r = row(i);
    var priceEl = box.querySelector('[data-rep-price]');
    var phEl = box.querySelector('[data-rep-ph]');
    var msgEl = box.querySelector('.rep-msg');
    var btn = box.querySelector('[data-repsend]');
    var val = parseFloat(String(priceEl.value || '').replace(/[^\d.]/g, ''));
    if (!val || val <= 0 || val > 100000) { msgEl.textContent = 'اكتب السعر الصح بالأرقام، من فضلك.'; priceEl.focus(); return; }
    if (btn) { btn.disabled = true; btn.textContent = 'بنبعت…'; }
    /* الحد الأدنى بس: رقم الدواء، السعر اللي ظاهر، السعر اللي اتكتب، والصيدلية اختياري.
       مفيش اسم ولا رقم تواصل ولا كلمة بحث ولا صفحة. */
    var payload = {
      drug: i,
      shown: r[7],
      price: val,
      pharmacy: String(phEl.value || '').slice(0, 120)
    };
    fetch(REPORT_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      credentials: 'omit'
    }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      countEvent('report');
      box.innerHTML = '<div class="rep-done">وصلنا البلاغ، شكرًا. بيراجع يدوي ومش بيغيّر السعر لوحده.</div>';
    }).catch(function () {
      if (btn) { btn.disabled = false; btn.textContent = 'إرسال البلاغ'; }
      msgEl.textContent = 'مش عارف أبعت دلوقتي. جرّب تاني بعد شوية.';
    });
  }
  function warnHtml() {
    return '<div class="note"><b>تنبيه:</b> هذه معلومات مرجعية فقط وليست توصية طبية. ' +
      'السعر المرجعي من بيانات ' + esc(priceAsOfLabel()) + ' وقد يكون تغيّر. ' +
      'السعر الرسمي تحدده هيئة الدواء المصرية، والمرجع النهائي هو السعر المطبوع على العلبة. ' +
      edaLink('تحقق من الصنف في موقع هيئة الدواء') + '</div>';
  }
  function edaLink(txt) {
    return '<a class="eda-link" href="' + EDA_URL + '" target="_blank" rel="noopener noreferrer">' + txt + '</a>';
  }

  var ROUTE_AR = {
    'ORAL.SOLID': 'فموي — صلب',
    'ORAL.LIQUID': 'فموي — سائل',
    'TOPICAL': 'استخدام خارجي',
    'INJECTION': 'حقن',
    'EYE': 'قطرة عين',
    'EAR': 'قطرة أذن',
    'RECTAL': 'شرجي',
    'VAGINAL': 'مهبلي',
    'SPRAY': 'بخاخ',
    'MOUTH': 'فموي — غرغرة',
    'SOAP': 'صابون',
    'EFF': 'فموي — فوار',
    'UNKNOWN': 'غير محدد'
  };
  function routeLabel(r) { return ROUTE_AR[routeOf(r)] || routeOf(r) || 'غير محدد'; }

  /* ---------- loading ---------- */

  function boot() {
    view.innerHTML = '<div class="skel">جاري تحميل قاعدة البيانات…</div>';
    fetch('data/drugs.json', { credentials: 'omit' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (d) {
        S.rows = d.rows;
        S.dict = d.dict;
        S.forms = d.forms || {};
        S.asOf = d.asOf || '';
        S.src = d.src || '';
        index();
        syncFavPrices();
        countEvent('session');
        S.ready = true;
        var ft = document.getElementById('ft-asof');
        if (ft) ft.textContent = priceAsOfLabel();
        route();
      })
      .catch(function (e) {
        S.error = true;
        view.innerHTML = '<div class="empty"><div class="e-t">تعذّر تحميل البيانات</div><div style="margin-top:6px">افتح الصفحة مرة أخرى مع اتصال بالإنترنت لتخزين البيانات على الجهاز.</div></div>';
        console.error(e);
      });
  }

  function index() {
    var n = S.rows.length;
    S.mfrGroups = new Map();
    S.mfrNames = new Map();
    S.nEn = new Array(n);
    S.nBrand = new Array(n);
    S.nAr = new Array(n);
    S.nSci = new Array(n);
    S.nMfr = new Array(n);
    var sciSeen = new Map();
    for (var i = 0; i < n; i++) {
      var r = S.rows[i];
      S.nEn[i] = norm(r[0] + ' ' + (r[1] || ''));
      S.nBrand[i] = norm(r[0]);
      S.nAr[i] = norm(r[2] || '');
      var sci = sciOf(r);
      S.nSci[i] = norm(sci);
      S.nMfr[i] = norm(mfrOf(r));
      if (S.nMfr[i]) {
        var mg = S.mfrGroups.get(S.nMfr[i]);
        if (!mg) { mg = []; S.mfrGroups.set(S.nMfr[i], mg); S.mfrNames.set(S.nMfr[i], mfrOf(r)); }
        mg.push(i);
      }
      var fk = famKey(r);
      if (fk) {
        var fl = S.famGroups.get(fk);
        if (!fl) { fl = []; S.famGroups.set(fk, fl); }
        fl.push(i);
      }
      if (sci) {
        var g = S.molGroups.get(r[3]);
        if (!g) { g = []; S.molGroups.set(r[3], g); }
        g.push(i);
        if (!sciSeen.has(r[3])) sciSeen.set(r[3], S.nSci[i]);
      }
    }
    S.brandMap = new Map();
    for (var bi = 0; bi < n; bi++) {
      var nb = S.nBrand[bi];
      if (nb && !S.brandMap.has(nb)) S.brandMap.set(nb, S.rows[bi][0]);
    }
    S.sciNorm = [];
    S.molGroups.forEach(function (list, idx) {
      S.sciNorm.push({ i: idx, n: sciSeen.get(idx), count: list.length });
    });
  }

  /* ---------- therapeutic families ---------- */

  // Ordered: first match wins, so put the narrow families before the broad ones.
  var FAMILIES = [
    ['antibiotic', 'المضادات الحيوية', /PENICILLIN|CEPHALOSPORIN|CEF[A-Z]|MACROLIDE|QUINOLONE|TETRACYCLIN|AMINOGLYCOS|ANTIBIOTIC|SULFONAMIDE|NITROFURAN|GLYCOPEPTIDE|OXAZOLIDINONE|CARBAPENEM|FUSIDIC|CHLORAMPHENICOL|CLINDAMYCIN|METRONIDAZOLE|LINEZOLID/],
    ['antifungal', 'مضادات الفطريات', /ANTIFUNGAL|ANTI-FUNGAL|TERBINAFINE|FLUCONAZOLE|CLOTRIMAZOLE|MICONAZOLE|KETOCONAZOLE|ITRACONAZOLE|NYSTATIN|GRISEOFULVIN/],
    ['antiviral', 'مضادات الفيروسات', /ANTIVIRAL|ANTI-VIRAL|ACYCLOVIR|OSELTAMIVIR|INTERFERON|HEPATITIS/],
    ['antiparasitic', 'مضادات الطفيليات', /ANTIPARASITIC|ANTHELMINTIC|ANTIMALARIAL|ANTIPROTOZOAL|SCABICIDE/],
    ['antiepileptic', 'مضادات الصرع', /ANTI-EPILEPTIC|ANTIEPILEPTIC|ANTICONVULSANT/],
    ['antidiabetic', 'أدوية السكر', /ANTIDIABETIC|ANTI-DIABETIC|INSULIN|HYPOGLYCEMIC|GLIPIZIDE|METFORMIN|GLIMEPIRIDE/],
    ['lipid', 'أدوية الكوليسترول', /LIPID|STATIN|CHOLESTEROL|HYPERLIPIDEMIA/],
    ['anticoagulant', 'مضادات التجلط', /ANTICOAGULANT|ANTIPLATELET|ANTI-PLATELET|THROMBOLYTIC|HEPARIN|WARFARIN/],
    ['antihypertensive', 'أدوية الضغط', /ANTI-HYPERTENSIVE|ANTIHYPERTENSIVE|ACE INHIBITOR|BETA BLOCKER|BETA-BLOCKER|CALCIUM CHANNEL|DIURETIC|ANGIOTENSIN|ANTI-ANGINAL|ANTIANGINAL/],
    ['cardiac', 'أدوية القلب', /CARDIAC|ANTI-ARRHYTHMIC|ANTIARRHYTHMIC|HEART FAILURE|DIGOXIN|INOTROPIC/],
    ['respiratory', 'الجهاز التنفسي', /BRONCHODILATOR|ASTHMA|COPD|EXPECTORANT|COUGH|DECONGESTANT|MUCOLYTIC|ANTITUSSIVE|RESPIRATORY/],
    ['git', 'الجهاز الهضمي', /ANTACID|PEPTIC ULCER|PROTON PUMP|ANTISPASMODIC|LAXATIVE|ANTIDIARRHEAL|ANTI-DIARRHEAL|ANTIEMETIC|ANTI-EMETIC|IRRITABLE BOWEL|LIVER|HEPATIC|COLON/],
    ['antidepressant', 'مضادات الاكتئاب', /ANTIDEPRESSANT|ANTI-DEPRESSANT|SSRI|SEROTONIN/],
    ['psych', 'أدوية نفسية وعصبية', /ANTIPSYCHOTIC|ANTI-PSYCHOTIC|ANXIOLYTIC|SEDATIVE|HYPNOTIC|ALZHEIMER|PARKINSON|NEUROPATHIC|NEUROLOGIC|MIGRAINE/],
    ['thyroid', 'الغدة الدرقية', /THYROID|LEVOTHYROXINE|CARBIMAZOLE|PROPYLTHIOURACIL/],
    ['hormone', 'هرمونات وستيرويدات', /CORTICOSTEROID|CORTISONE|PREDNISOLONE|ANDROGEN|TESTOSTERONE|ESTROGEN|PROGESTERONE|HORMONE|ANABOLIC/],
    ['oncology', 'الأورام', /ANTINEOPLASTIC|ANTI-NEOPLASTIC|CHEMOTHERAPY|ONCOLOG|CYTOTOXIC/],
    ['immuno', 'المناعة', /IMMUNOSUPPRESS|IMMUNOMODULAT|IMMUNOGLOBULIN|VACCINE/],
    ['urology', 'المسالك البولية', /URINARY|UROLOG|PROSTATE|BLADDER|KIDNEY|RENAL/],
    ['gyn', 'النساء والتوليد', /GYNECOLOG|VAGINAL|CONTRACEPT|UTERINE|MENSTRUAL/],
    ['anemia', 'الدم والأنيميا', /ANEMIA|HAEMATINIC|HEMATINIC|FOLIC ACID|ERYTHROPOIETIN|BLOOD/],
    ['anesthesia', 'التخدير', /ANESTHETIC|ANAESTHETIC|ANESTHESIA/],
    ['musculoskeletal', 'عظام ومفاصل', /OSTEOPOROSIS|JOINT|MUSCLE RELAXANT|GOUT|RHEUMATOID|ARTHRITIS/],
    ['eye', 'العيون', /EYE|OPHTHALMIC|CONJUNCTIV/],
    ['ent', 'الأنف والأذن', /NASAL|OTIC|SINUS|RHINITIS/],
    ['derma', 'الجلد', /SKIN|ACNE|TOPICAL|ECZEMA|PSORIASIS|DERMAT|SEBORRHEIC|WART|CALLUS/],
    ['vitamin', 'فيتامينات ومكملات', /VITAMIN|MINERAL|SUPPLEMENT|IMMUNITY BOOSTER|ANTIOXIDANT|ANTI OXIDANT|MULTIVITAMIN|IRON|CALCIUM|ZINC/],
    ['nsaid', 'مسكنات ومضادات التهاب', /NSAID|ANALGESIC|ANTIPYRETIC|ANTI-INFLAMMATORY|ANTI INFLAMMATORY|PARACETAMOL|DICLOFENAC|IBUPROFEN|NAPROXEN|KETOROLAC/],
    ['antihistamine', 'مضادات الحساسية', /ANTI-HISTAMINE|ANTIHISTAMINE|ANTI HISTAMINE|ALLERGY|CETIRIZINE|LORATADINE|CHLORPHENAMINE/]
  ];

  var famCache = new Map();

  function famKey(r) {
    var c = clsOf(r);
    if (!c) return '';
    var k = r[5];
    var hit = famCache.get(k);
    if (hit !== undefined) return hit;
    var up = c.toUpperCase();
    var out = '';
    for (var i = 0; i < FAMILIES.length; i++) {
      if (FAMILIES[i][2].test(up)) { out = FAMILIES[i][0]; break; }
    }
    famCache.set(k, out);
    return out;
  }

  function famAr(key) {
    for (var i = 0; i < FAMILIES.length; i++) if (FAMILIES[i][0] === key) return FAMILIES[i][1];
    return key;
  }

  function familyOf(r) {
    var fk = famKey(r);
    if (!fk) return null;
    var all = S.famGroups.get(fk) || [];
    var sameForm = [], anyForm = [];
    for (var i = 0; i < all.length; i++) {
      var x = row(all[i]);
      if (r[3] && x[3] === r[3]) continue;
      anyForm.push(all[i]);
      if (x[8] === r[8]) sameForm.push(all[i]);
    }
    var narrow = sameForm.length >= 3;
    var items = narrow ? sameForm : anyForm;
    if (items.length < 3) return null;
    var withU = 0;
    for (var j = 0; j < items.length; j++) { if (row(items[j])[11] > 0) withU++; }
    var byUnit = withU >= Math.max(2, Math.ceil(items.length * 0.7));
    /* مرجعي بس: مش مرتب بالسعر ومش بيدخل أي مقارنة سعرية */
    items.sort(function (a, b) { return arName(row(a)).localeCompare(arName(row(b)), 'ar'); });
    var total = items.length;
    if (items.length > 60) items = items.slice(0, 60);
    return { key: fk, ar: famAr(fk), items: items, total: total, byUnit: byUnit, narrow: narrow, comparable: false };
  }

  function wildRe(tok) {
    var esc = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\*/g, '.*');
    try { return new RegExp(esc); } catch (e) { return null; }
  }

  function wildHit(i, re) {
    var f = [S.nBrand[i], S.nEn[i], S.nAr[i], S.nSci[i], S.nMfr[i]];
    for (var k = 0; k < f.length; k++) {
      var v = f[k];
      if (!v) continue;
      if (re.test(v)) return true;
    }
    return false;
  }

  /* ---------- search ---------- */

  function scoreField(hay, tok, w) {
    if (!hay) return 0;
    if (hay === tok) return 100 * w;
    if (hay.indexOf(tok) === 0) return 82 * w;
    var at = hay.indexOf(tok);
    if (at > 0) {
      var boundary = hay.charAt(at - 1) === ' ';
      return (boundary ? 70 : 54) * w;
    }
    if (tok.length >= 3) {
      var need = tok.length <= 4 ? 0.8 : (tok.length <= 6 ? 0.68 : 0.6);
      if (dice(hay, tok) >= need) return 20 * w;
    }
    return 0;
  }

  function bigrams(s) {
    var out = new Set();
    for (var i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
    return out;
  }
  var diceCache = new Map();
  function dice(hay, tok) {
    var words = hay.split(' ');
    var best = 0;
    for (var w = 0; w < words.length; w++) {
      var word = words[w];
      if (Math.abs(word.length - tok.length) > 4) continue;
      var key = word + '|' + tok;
      var v = diceCache.get(key);
      if (v === undefined) {
        var a = bigrams(word), b = bigrams(tok), shared = 0;
        b.forEach(function (g) { if (a.has(g)) shared++; });
        v = (a.size + b.size) ? (2 * shared) / (a.size + b.size) : 0;
        diceCache.set(key, v);
      }
      if (v > best) best = v;
    }
    return best;
  }

  function search(q) {
    var raw = String(q).trim().toLowerCase().split(/\s+/).filter(Boolean);
    var toks = [], wres = [];
    for (var ri = 0; ri < raw.length; ri++) {
      var rt = raw[ri];
      if (rt.indexOf('*') >= 0) {
        var rx = wildRe(rt);
        toks.push(null);
        if (rx) wres.push(rx);
      } else {
        var nt = norm(rt).replace(/^\u0627\u0644(?=..+$)/, '');
        if (nt) toks.push(nt);
      }
    }
    if (!toks.length && !wres.length) return { hits: [], mols: [] };
    var hits = [];
    for (var i = 0; i < S.rows.length; i++) {
      var total = 0, ok = true;
      for (var t = 0; t < toks.length; t++) {
        var tok = toks[t];
        if (tok === null) continue;
        var b = Math.max(
          scoreField(S.nAr[i], tok, 1.0),
          scoreField(S.nBrand[i], tok, 1.0),
          scoreField(S.nEn[i], tok, 0.9),
          scoreField(S.nSci[i], tok, 0.8),
          scoreField(S.nMfr[i], tok, 0.75)
        );
        if (b === 0) { ok = false; break; }
        total += b;
      }
      if (ok && wres.length) {
        for (var w = 0; w < wres.length; w++) {
          if (!wildHit(i, wres[w])) { ok = false; break; }
          total += 60;
        }
      }
      if (ok) hits.push([total, i]);
    }
    if (hits.length) {
      var solid = false;
      for (var h = 0; h < hits.length; h++) { if (hits[h][0] >= 40) { solid = true; break; } }
      if (solid) hits = hits.filter(function (x) { return x[0] >= 40; });
    }
    hits.sort(function (a, b) {
      if (b[0] !== a[0]) return b[0] - a[0];
      var ra = S.rows[a[1]], rb = S.rows[b[1]];
      var wa = S.nBrand[a[1]].split(' ').length, wb = S.nBrand[b[1]].split(' ').length;
      if (wa !== wb) return wa - wb;
      var cmp = S.nBrand[a[1]].localeCompare(S.nBrand[b[1]]);
      if (cmp) return cmp;
      return ra[7] - rb[7];
    });

    // ingredient matches: query equals / prefixes a molecule name
    var qn = norm(q);
    var mols = [];
    if (qn.length >= 4 && q.indexOf('*') < 0) {
      for (var m = 0; m < S.sciNorm.length; m++) {
        var sn = S.sciNorm[m];
        if (!sn.n) continue;
        if (sn.n === qn || sn.n.indexOf(qn) === 0 || (' ' + sn.n).indexOf(' ' + qn) > 0) {
          mols.push(sn);
        }
      }
      mols.sort(function (a, b) { return b.count - a.count; });
      mols = mols.slice(0, 2);
    }
    return { hits: hits, mols: mols };
  }

  /* ---------- shared partials ---------- */

  function rowHtml(i, opts) {
    var r = row(i);
    opts = opts || {};
    var sci = sciOf(r);
    var hasAr = !!(r[2] || '').trim();
    var sub = hasAr
      ? esc(r[0]) + (r[1] ? ' <span class="sp">' + esc(r[1]) + '</span>' : '')
      : esc(r[1] || '');
    var unit = hasUnitLine(r) ? '<div class="px-u num">' + perUnit(r[11]) + ' <span>/ ' + esc(r[12]) + '</span></div>' : '';
    var alts = (S.molGroups.get(r[3]) || []).length - 1;
    var meta = [];
    if (r[10]) meta.push('<span class="mt"><b class="num">' + r[10] + '</b> ' + esc(unitWord(r)) + '</span>');
    if (alts > 0) meta.push('<span class="mt"><b class="num">' + alts + '</b> بديل</span>');
    return '<a class="row" href="#/d/' + i + '">' +
      '<div class="row-main">' +
      '<div class="nm">' + esc(arName(r)) + '</div>' +
      '<div class="sub">' + sub + '</div>' +
      (opts.mol !== false && sci ? '<span class="mol ltr">' + esc(shortSci(prettySci(sci))) + '</span>' : '') +
      (meta.length ? '<div class="row-meta">' + meta.join('<span class="dot"></span>') + '</div>' : '') +
      '</div>' +
      '<div class="px"><div class="px-p num">' + money(r[7]) + '<i>ج.م</i></div>' + unit + '</div>' +
      '</a>';
  }

  function sortBarHtml() {
    function b(v, t) {
      return '<button type="button" data-sort="' + v + '"' + (S.sort === v ? ' class="on"' : '') + '>' + t + '</button>';
    }
    return '<div class="sortbar" role="group" aria-label="ترتيب النتائج">' +
      '<span class="sb-k">الترتيب</span>' + b('price', 'الأرخص أولاً') + b('alpha', 'أبجدي') + '</div>';
  }

  /* image search query: brand + strength + form, so a syrup never returns tablets */
  var FORM_EN = {
    tablet: 'tablets', caplet: 'tablets', capsule: 'capsules', eff: 'effervescent tablets',
    liquid: 'syrup', drops: 'drops', injection: 'injection', suppository: 'suppositories',
    cream: 'cream', ointment: 'ointment', gel: 'gel', spray: 'spray', sachet: 'sachets',
    solution: 'solution', lotion: 'lotion', shampoo: 'shampoo', soap: 'soap', patch: 'patch',
    powder: 'powder', mouthwash: 'mouthwash', nebulizer: 'nebulizer solution', pessary: 'pessaries',
    foam: 'foam', serum: 'serum', oil: 'oil', paste: 'paste', emulsion: 'emulsion'
  };
  var SPEC_FORM = [
    [/SUSP/, 'suspension'], [/SYRUP|SYR\b/, 'syrup'], [/SOLUTION|SOLN/, 'solution'],
    [/F\.C\.TABS?|FILM/, 'film-coated tablets'], [/TABS?\b/, 'tablets'], [/CAPS?\b/, 'capsules'],
    [/SUPP/, 'suppositories'], [/INJ|VIAL|AMP/, 'injection'], [/CREAM/, 'cream'],
    [/OINT/, 'ointment'], [/GEL/, 'gel'], [/SPRAY/, 'spray'], [/SACHET/, 'sachets'],
    [/POWDER/, 'powder'], [/DROPS?\b/, 'drops'], [/EFF/, 'effervescent tablets']
  ];
  function formWordEn(r) {
    var spec = (r[1] || '').toUpperCase();
    for (var i = 0; i < SPEC_FORM.length; i++) {
      if (SPEC_FORM[i][0].test(spec)) return SPEC_FORM[i][1];
    }
    return FORM_EN[r[8]] || '';
  }
  var FORM_IN_NAME = /TABLET|TABS?\b|CAPSULE|CAPS?\b|SYRUP|SUSP|SOLUTION|SOLN|INJ|CREAM|OINT|GEL|SPRAY|SACHET|POWDER|DROPS?\b|INHALER|SHAMPOO|WASH|SUPPOSITOR|LOTION|SOAP/;
  function imgQuery(r) {
    var base = r[0] || '';
    var spec = r[1] || '';
    if (spec) {
      var k = base.toUpperCase().indexOf(spec.toUpperCase());
      if (k > 0) base = base.slice(0, k).trim();
    }
    var parts = [base];
    var flatBase = base.replace(/\s+/g, '').toUpperCase();
    if (r[9] && flatBase.indexOf(r[9].replace(/\s+/g, '').toUpperCase()) < 0) parts.push(r[9]);
    if (!FORM_IN_NAME.test(base.toUpperCase())) {
      var fw = formWordEn(r);
      if (fw) parts.push(fw);
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }

  function molBtnHtml(r) {
    if (!r[3]) return '';
    var list = S.molGroups.get(r[3]) || [];
    if (list.length < 2) return '';
    return '<a class="mol-btn" href="#/m/' + r[3] + '">كل الأدوية بنفس المادة الفعالة' +
      '<span class="mb-n num">' + list.length + '</span></a>';
  }

  function molCardHtml(m) {
    var name = prettySci(S.dict.sci[m.i]);
    return '<a class="mol-card" href="#/m/' + m.i + '">' +
      '<div class="mc-l"><div class="mc-k">مادة فعالة</div>' +
      '<div class="mc-n ltr">' + esc(name) + '</div>' +
      '<div class="mc-c">' + m.count + ' دواء بنفس التركيب</div></div>' +
      '<span class="mc-go"><svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg></span>' +
      '</a>';
  }

  /* ---------- views ---------- */

  function renderHome() {
    var n = S.rows.length.toLocaleString('en-US');
    var chips = ['Panadol', 'Concor', 'Augmentin', 'فوسفورون', 'Insulin', 'فيتامين د'];
    var html = '<div class="hero">' +
      '<h1>دليل سريع لأدوية السوق المصري</h1>' +
      '<p>ابحث بالاسم التجاري أو بالمادة الفعالة، وشوف البدائل بنفس التركيب مرتبة بالسعر.</p>' +
      '</div>' +
      '<div class="fact-strip">' +
      '<div><span>أدوية</span><b class="num">' + n + '</b></div>' +
      '<div><span>آخر تحديث للأسعار</span><b>' + esc(priceAsOfLabel()) + '</b></div>' +
      '<div><span>إعلانات</span><b>لا يوجد</b></div>' +
      '</div>' +
      homeSnapshotWarn() +
      homeExtras() +
      '<div class="sec-t">جرّب</div><div class="chips">' +
      chips.map(function (c) { return '<button class="chip" data-q="' + esc(c) + '">' + esc(c) + '</button>'; }).join('') +
      '</div>' +
      '<div class="sec-t">إزاي تستخدمه</div>' +
      '<div class="card pad"><ol class="how">' +
      '<li>اكتب اسم الدواء أو المادة الفعالة، بالعربي أو الإنجليزي.</li>' +
      '<li>افتح صفحة الدواء: السعر المرجعي، وأقرب البدائل بنفس الشكل والتركيز مرتبة بسعر الوحدة.</li>' +
      '<li>ثبّت التطبيق على الشاشة الرئيسية، ويفتح بعد كده بدون إنترنت.</li>' +
      '</ol><div class="hint-star">مش متأكد من الحروف؟ اكتب <b>*</b> بدل الناقص: ' +
      '<span class="ltr">*gm*n*600</span> يطلع أوجمنتين 600.</div></div>' +
      '<div class="note">' +
      '<b>تنبيه:</b> الأسعار المرجعية الرسمية وقد تتغير، والبيانات للاستخدام المهني كمرجع فقط. ' +
      'لا تُستخدم كتوصية علاجية — القرار النهائي للطبيب أو الصيدلي.</div>';
    view.innerHTML = html;
    document.title = 'دليل الدوا — أسعار وبدائل الأدوية في مصر';
  }

  function renderCompany(name) {
    var nn = norm(name);
    var list = S.mfrGroups.get(nn) || [];
    if (!list.length) { renderNotFound(); return; }
    var disp = S.mfrNames.get(nn) || name;
    var shown = list;
    var html = '<div class="res-head"><span class="c">' + list.length.toLocaleString('en-US') + ' دواء</span>' +
      '<span class="c">شركة <span class="ltr">' + esc(disp) + '</span></span></div>' +
      '<div class="list">' + shown.map(function (i) { return rowHtml(i); }).join('') + '</div>' +
      '<div class="note quiet">كل الأدوية المسجلة باسم الشركة دي في القاعدة. الأسعار مرجعية رسمية وقد تتغير.</div>';
    view.innerHTML = html;
    document.title = 'أدوية شركة ' + disp + ' — دليل الدوا';
    window.scrollTo(0, 0);
  }

  function fmtRange() {
    var f = S.filt;
    if (f.pmin == null && f.pmax == null) return '';
    return (f.pmin == null ? '0' : f.pmin) + '–' + (f.pmax == null ? '…' : f.pmax);
  }

  function filtActive() {
    var f = S.filt;
    return !!(f && (f.mols.length || f.pmin != null || f.pmax != null));
  }

  function molOptions(hits) {
    var map = new Map();
    for (var i = 0; i < hits.length; i++) {
      var r = S.rows[hits[i][1]];
      var key = String(r[3] || '');
      var o = map.get(key);
      if (!o) { o = { key: key, n: 0 }; map.set(key, o); }
      o.n++;
    }
    var out = [];
    map.forEach(function (o) {
      o.name = o.key ? prettySci(S.dict.sci[o.key]) : 'بدون مادة فعالة مسجلة';
      out.push(o);
    });
    out.sort(function (a, b) { return b.n - a.n || a.name.localeCompare(b.name); });
    return out;
  }

  function priceBounds(hits) {
    var arr = [];
    for (var i = 0; i < hits.length; i++) {
      var p = S.rows[hits[i][1]][7];
      if (p > 0) arr.push(p);
    }
    if (!arr.length) return { lo: 0, hi: 0, max: 0 };
    arr.sort(function (a, b) { return a - b; });
    var max = Math.ceil(arr[arr.length - 1]);
    var hi = Math.ceil(arr[Math.min(arr.length - 1, Math.floor(arr.length * 0.95))]);
    if (hi <= 0) hi = max;
    return { lo: Math.floor(arr[0]), hi: hi, max: max };
  }

  function priceCount(lo, hi) {
    var f = S.filt, arr = S.pHits || [], n = 0;
    var bd = S.pBd || { lo: 0, hi: 0 };
    var useLo = lo <= bd.lo ? 0 : lo;
    var useHi = hi >= bd.hi ? Infinity : hi;
    for (var i = 0; i < arr.length; i++) {
      var r = S.rows[arr[i][1]];
      if (f.mols.length && f.mols.indexOf(String(r[3] || '')) < 0) continue;
      var p = r[7];
      if (p < useLo || p > useHi) continue;
      n++;
    }
    return n;
  }

  function molPanelHtml() {
    var opts = molOptions(S.pHits);
    var f = S.filt;
    var rows = opts.slice(0, 600).map(function (o) {
      var on = f.mols.indexOf(o.key) >= 0;
      return '<label class="frow" data-name="' + esc(norm(o.name)) + '">' +
        '<input type="checkbox" data-mol="' + esc(o.key) + '"' + (on ? ' checked' : '') + '>' +
        '<span class="fn">' + esc(o.name) + '</span><span class="fcount num">' + o.n + '</span></label>';
    }).join('');
    return '<div class="fpanel">' +
      '<input class="fin" id="fmol" type="search" placeholder="دوّر في المواد الفعالة" autocomplete="off" value="' + esc(S.filtMq || '') + '">' +
      '<div class="flist" id="flist">' + rows + '</div>' +
      (opts.length > 600 ? '<div class="fnote">معروض أكتر 600 مادة — ضيّق البحث فوق.</div>' : '') +
      '</div>';
  }

  function pricePanelHtml() {
    var b = S.pBd || priceBounds(S.pHits);
    var f = S.filt;
    if (b.hi <= b.lo) return '<div class="fpanel"><div class="fnote">كل النتايج في نفس السعر تقريباً.</div></div>';
    var lo = f.pmin == null ? b.lo : Math.min(Math.max(f.pmin, b.lo), b.hi);
    var hi = f.pmax == null ? b.hi : Math.min(Math.max(f.pmax, b.lo), b.hi);
    var hiTxt = (hi >= b.hi && b.max > b.hi) ? 'الكل' : hi;
    var step = (b.hi - b.lo) > 400 ? 5 : 1;
    return '<div class="fpanel">' +
      '<div class="prow"><span class="pl">أقل سعر</span>' +
      '<input class="prange" type="range" id="pmin" min="' + b.lo + '" max="' + b.hi + '" step="' + step + '" value="' + lo + '">' +
      '<b class="num" id="pminv">' + lo + '</b></div>' +
      '<div class="prow"><span class="pl">أعلى سعر</span>' +
      '<input class="prange" type="range" id="pmax" min="' + b.lo + '" max="' + b.hi + '" step="' + step + '" value="' + hi + '">' +
      '<b class="num" id="pmaxv">' + hiTxt + '</b></div>' +
      '<button class="pbtn" data-apply-price="1">عرض <b class="num" id="pcount">' + priceCount(lo, hi) + '</b> نتيجة</button>' +
      '</div>';
  }

  function brandChips(all) {
    if (all.length < 2) return '';
    var counts = new Map();
    var top = all.slice(0, 25);
    for (var i = 0; i < top.length; i++) {
      var k = S.rows[top[i][1]][3];
      if (!k) continue;
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    var best = 0, bestN = 0;
    counts.forEach(function (n, k) { if (n > bestN) { best = k; bestN = n; } });
    if (!best) return '';
    var group = S.molGroups.get(best) || [];
    if (group.length < 3) return '';
    var have = new Set();
    for (var j = 0; j < top.length; j++) have.add(norm(S.rows[top[j][1]][2] || S.rows[top[j][1]][0]));
    var seen = new Set(), out = [];
    for (var g = 0; g < group.length && out.length < 10; g++) {
      var r = S.rows[group[g]];
      var nm = r[2] || r[0];
      if (!nm || nm.length > 20 || /[0-9]/.test(nm)) continue;
      var nn = norm(nm);
      if (have.has(nn) || seen.has(nn)) continue;
      seen.add(nn);
      out.push(nm);
    }
    if (out.length < 2) return '';
    return '<div class="sec-t">أسماء تانية بنفس المادة الفعالة</div><div class="chips">' +
      out.map(function (c) { return '<button class="chip" data-q="' + esc(c) + '">' + esc(c) + '</button>'; }).join('') +
      '</div>';
  }

  function suggestHtml(q) {
    var qn = norm(q);
    var brands = [];
    if (qn.length >= 3 && S.brandMap) {
      var scored = [];
      S.brandMap.forEach(function (disp, nb) {
        if (Math.abs(nb.length - qn.length) > 6) return;
        var sc = dice(nb, qn);
        if (sc >= 0.45) scored.push([sc, nb, disp]);
      });
      scored.sort(function (a, b) { return b[0] - a[0]; });
      var seen = new Set();
      for (var i = 0; i < scored.length && brands.length < 6; i++) {
        if (seen.has(scored[i][1])) continue;
        seen.add(scored[i][1]);
        brands.push(scored[i][2]);
      }
    }
    var cats = categories().slice(0, 6);
    var h = '<div class="card empty"><div class="e-t">مفيش دواء اسمه «' + esc(q) + '»</div>' +
      '<div class="e-sub">جرّب اسم تاني، أو المادة الفعالة بالإنجليزي، أو ابدأ من تصنيف.</div>';
    if (brands.length) {
      h += '<div class="sug-k">يمكن تقصد</div><div class="chips sug-chips">' +
        brands.map(function (b) {
          return '<button type="button" class="chip" data-q="' + esc(b) + '">' + esc(b) + '</button>';
        }).join('') + '</div>';
    }
    h += '<div class="sug-k">أو ابدأ من تصنيف</div><div class="chips sug-chips">' +
      cats.map(function (c) {
        return '<a class="chip" href="#/t/' + encodeURIComponent(c.key) + '">' + esc(CAT_AR[c.key] || c.key) + '</a>';
      }).join('') + '</div>' +
      '<div class="sug-note">الأسعار من بيانات ' + esc(priceAsOfLabel()) + '، ومكتوبة زي ما هي في القاعدة.</div></div>';
    return h;
  }

  function renderSearch(q) {
    var res = search(q);
    if (S.filtQ !== q) {
      S.filtQ = q;
      S.filt = { mols: [], pmin: null, pmax: null };
      S.filtOpen = null;
      S.filtMq = '';
    }
    var all = res.hits;
    if (q && all.length) { pushRecent(q); countEvent('search'); }
    S.pHits = all;
    S.pBd = priceBounds(all);
    var f = S.filt;
    var filtered = all.filter(function (h) {
      var r = S.rows[h[1]];
      if (f.mols.length && f.mols.indexOf(String(r[3] || '')) < 0) return false;
      if (f.pmin != null && r[7] < f.pmin) return false;
      if (f.pmax != null && r[7] > f.pmax) return false;
      return true;
    });
    var html = '';
    if (res.mols.length) html += res.mols.map(molCardHtml).join('');
    if (all.length > 1) {
      html += '<div class="fbar">' +
        '<button class="fbtn' + (f.mols.length ? ' on' : '') + (S.filtOpen === 'mol' ? ' open' : '') + '" data-f="mol">المادة الفعالة' +
        (f.mols.length ? '<b>' + f.mols.length + '</b>' : '') + '</button>' +
        '<button class="fbtn' + ((f.pmin != null || f.pmax != null) ? ' on' : '') + (S.filtOpen === 'price' ? ' open' : '') + '" data-f="price">السعر' +
        ((f.pmin != null || f.pmax != null) ? '<b class="num">' + fmtRange() + '</b>' : '') + '</button>' +
        (filtActive() ? '<button class="fclear" data-fclear="1">مسح الفلتر</button>' : '') +
        '</div>';
      if (S.filtOpen === 'mol') html += molPanelHtml();
      if (S.filtOpen === 'price') html += pricePanelHtml();
    }
    var cnt = filtered.length;
    var head = cnt.toLocaleString('en-US') + ' نتيجة' +
      (filtActive() ? ' من ' + all.length.toLocaleString('en-US') : '');
    html += '<div class="res-head"><span class="c">' + (cnt ? head : 'لا توجد نتائج') + '</span><span class="c">' + esc(q) + '</span></div>';
    if (!cnt) {
      html += filtActive()
        ? '<div class="card empty"><div class="e-t">مفيش نتائج بالفلتر ده</div><div style="margin-top:6px">وسّع السعر أو شيل فلتر المادة الفعالة.</div></div>'
        : suggestHtml(q);
    } else {
      html += brandChips(all);
      var shown = filtered.slice(0, MAX_ROWS);
      html += '<div class="list">' + shown.map(function (h) { return rowHtml(h[1]); }).join('') +
        (cnt > MAX_ROWS ? '<div class="more">بتعرض أول ' + MAX_ROWS + ' نتيجة من ' + cnt + ' — كمّل الاسم أو ضيّق بالفلتر</div>' : '') +
        '</div>';
    }
    view.innerHTML = html;
    if (S.filtOpen === 'mol' && S.filtMq) filterMolList(S.filtMq);
    document.title = q + ' — دليل الدوا';
  }

  function filterMolList(v) {
    S.filtMq = v || '';
    var list = document.getElementById('flist');
    if (!list) return;
    var nv = norm(S.filtMq);
    var rows = list.querySelectorAll('.frow');
    for (var i = 0; i < rows.length; i++) {
      var nm = rows[i].getAttribute('data-name') || '';
      rows[i].hidden = !!(nv && nm.indexOf(nv) < 0);
    }
  }

  function syncPrice() {
    var a = document.getElementById('pmin'), b = document.getElementById('pmax');
    if (!a || !b) return;
    var lo = +a.value, hi = +b.value;
    if (lo > hi) {
      if (document.activeElement === a) { a.value = hi; lo = hi; } else { b.value = lo; hi = lo; }
    }
    var bd = S.pBd || { lo: 0, hi: 0, max: 0 };
    var la = document.getElementById('pminv'), lb = document.getElementById('pmaxv'), lc = document.getElementById('pcount');
    if (la) la.textContent = lo;
    if (lb) lb.textContent = (hi >= bd.hi && bd.max > bd.hi) ? 'الكل' : hi;
    if (lc) lc.textContent = priceCount(lo, hi);
  }

  function applyPrice() {
    var a = document.getElementById('pmin'), b = document.getElementById('pmax');
    if (!a || !b) return;
    var lo = +a.value, hi = +b.value;
    var bd = S.pBd || priceBounds(S.pHits);
    S.filt.pmin = lo <= bd.lo ? null : lo;
    S.filt.pmax = hi >= bd.hi ? null : hi;
    S.filtOpen = null;
    renderSearch(S.filtQ);
  }

  function groupKey(r) { return (r[8] || 'other') + '|' + (r[9] || ''); }

  function useUnitPrice(items) {
    var withPpu = 0;
    for (var i = 0; i < items.length; i++) { if (row(items[i])[11] > 0) withPpu++; }
    return withPpu >= Math.max(2, Math.ceil(items.length * 0.7));
  }

  function priceKey(i, byUnit) {
    var r = row(i);
    return byUnit ? (r[11] || Infinity) : r[7];
  }

  function buildGroups(idxs, currentIdx) {
    var map = new Map();
    idxs.forEach(function (i) {
      var k = groupKey(row(i));
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(i);
    });
    var groups = [];
    map.forEach(function (list, k) {
      var parts = k.split('|');
      var byUnit = useUnitPrice(list);
      /* المقارنة السعرية مسموحة بس جوه مجموعة شكل وتركيز متطابقين ومعروفين */
      var comparable = !!(parts[0] && parts[0] !== 'other' && parts[1] && String(parts[1]).trim());
      if (S.sort === 'alpha' || !comparable) {
        list.sort(function (a, b) {
          return arName(row(a)).localeCompare(arName(row(b)), 'ar');
        });
      } else {
        list.sort(function (a, b) {
          if (currentIdx != null) {
            if (a === currentIdx) return -1;
            if (b === currentIdx) return 1;
          }
          var pa = priceKey(a, byUnit), pb = priceKey(b, byUnit);
          return pa === pb ? 0 : (pa < pb ? -1 : 1);
        });
      }
      groups.push({ form: parts[0], strength: parts[1], items: list, byUnit: byUnit, comparable: comparable });
    });
    groups.sort(function (a, b) {
      var ca = currentIdx != null && a.items.indexOf(currentIdx) >= 0 ? 1 : 0;
      var cb = currentIdx != null && b.items.indexOf(currentIdx) >= 0 ? 1 : 0;
      if (ca !== cb) return cb - ca;
      if (a.items.length !== b.items.length) return b.items.length - a.items.length;
      return a.form.localeCompare(b.form);
    });
    return groups;
  }

  function altListHtml(g, currentIdx) {
    var byUnit = g.byUnit != null ? g.byUnit : useUnitPrice(g.items);
    var best = null, bestP = Infinity;
    g.items.forEach(function (i) {
      var p = priceKey(i, byUnit);
      if (p < bestP) { bestP = p; best = i; }
    });
    var shown = g.items.slice(0, GROUP_CAP);
    var rest = g.items.slice(GROUP_CAP);
    var comparable = g.comparable === true;
    var refP = (currentIdx != null && comparable) ? priceKey(currentIdx, byUnit) : null;
    var three = currentIdx != null && comparable;
    function deltaCell(i, p) {
      if (!three) return '';
      if (i === currentIdx) return '<div class="alt-delta"></div>';
      if (!isFinite(p) || !isFinite(refP)) return '<div class="alt-delta"></div>';
      var d = refP - p;
      var unit = byUnit ? '<span class="du">للوحدة</span>' : '';
      if (Math.abs(d) < 0.01) return '<div class="alt-delta"><span class="dl">نفس السعر</span></div>';
      if (d > 0) {
        return '<div class="alt-delta"><span class="dl">وفّر</span><b class="dv num">' + money(d) + ' ج.م</b>' + unit + '</div>';
      }
      return '<div class="alt-delta"><span class="dl">أغلى بـ</span><b class="dv up num">' + money(-d) + ' ج.م</b>' + unit + '</div>';
    }
    function item(i) {
      var r = row(i);
      var p = priceKey(i, byUnit);
      var isCur = i === currentIdx;
      var isBest = comparable && i === best;
      return '<a class="alt' + (isCur ? ' cur' : '') + (three ? '' : ' two') + '" href="#/d/' + i + '">' +
        '<div class="alt-main"><div class="an">' + esc(arName(r)) +
        (isBest ? '<span class="badge">الأرخص</span>' : '') +
        (isCur ? '<span class="badge here">الحالي</span>' : '') +
        '</div><div class="ab">' + esc(r[0]) + (r[1] ? ' · <span class="ltr">' + esc(r[1]) + '</span>' : '') + '</div></div>' +
        '<div class="alt-price"><b class="num">' + money(r[7]) + '</b>' +
        (hasUnitLine(r) ? '<small class="num">' + perUnit(r[11]) + '</small>' : '') +
        '</div>' +
        deltaCell(i, p) +
        '</a>';
    }
    var html = '<div class="alt-head' + (three ? ' three' : ' two') + '"><span>الدواء</span><span>السعر (ج.م)</span>' +
      (three ? '<span>الفرق عن الحالي</span>' : '') + '</div>' +
      '<div class="card list alts' + (three ? ' three' : ' two') + '">' + shown.map(item).join('');
    if (rest.length) {
      html += '<details class="more-alt"><summary>عرض ' + rest.length + ' بديل تاني</summary>' + rest.map(item).join('') + '</details>';
    }
    html += '</div>';
    return html;
  }

  function renderMolecule(sciIdx) {
    var list = S.molGroups.get(sciIdx) || [];
    var name = prettySci(S.dict.sci[sciIdx] || '');
    if (!list.length) { renderNotFound(); return; }
    var prices = list.map(function (i) { return row(i)[7]; }).filter(Boolean);
    var lo = Math.min.apply(null, prices), hi = Math.max.apply(null, prices);
    var html = '<div class="dp-top"><h1 class="dp-name ltr">' + esc(name) + '</h1>' +
      '<div class="dp-en">' + list.length + ' دواء مسجل بنفس المادة الفعالة · من ' + money(lo) + ' إلى ' + money(hi) + ' ج.م</div>' +
      '<a class="back" href="#/"><svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg> بحث جديد</a></div>';
    html += sortBarHtml();
    var groups = buildGroups(list, null);
    groups.forEach(function (g) {
      html += '<div class="grp"><div class="grp-h"><span class="gt">' + esc(S.forms[g.form] || S.forms.other) + '</span>' +
        (g.strength ? '<span class="gs ltr">' + esc(g.strength) + '</span>' : '<span class="gs">تركيز غير محدد</span>') +
        (g.byUnit && S.sort === 'price' ? '<span class="gu">بسعر الوحدة</span>' : '') +
        (g.comparable ? '' : '<span class="gu">مرجعي — مش مقارنة سعر</span>') +
        '<span class="gc">' + g.items.length + '</span></div>' + altListHtml(g, null) + '</div>';
    });
    html += '<div class="note">' + (S.sort === 'alpha'
      ? 'كل مجموعة بنفس الشكل والتركيز، ومرتبة أبجدياً. '
      : 'كل مجموعة بنفس الشكل والتركيز، ومرتبة بسعر الوحدة (قرص/كبسولة/كيس/مل). ') +
      'لو حجم العبوة مش واضح في اسم الصنف، بتترتب بسعر العبوة من غير نسبة فرق. ' +
      'الأسعار المرجعية الرسمية وقد تتغير — راجع السعر قبل البيع.</div>';
    view.innerHTML = html;
    document.title = name + ' — دليل الدوا';
  }

  function renderDrug(i) {
    var r = row(i);
    if (!r) { renderNotFound(); return; }
    var sci = sciOf(r);
    var facts = [];
    if (sci) facts.push(['المادة الفعالة', '<a class="fact-link ltr" href="#/m/' + r[3] + '">' + esc(prettySci(sci)) + '</a>']);
    if (mfrOf(r)) facts.push(['الشركة', '<a class="fact-link ltr" href="#/c/' + encodeURIComponent(mfrOf(r)) + '">' + esc(mfrOf(r)) + '</a>']);
    if (routeLabel(r)) facts.push(['طريقة الاستخدام', esc(routeLabel(r))]);
    if (clsOf(r)) facts.push(['التصنيف', '<span class="ltr">' + esc(prettyCls(clsOf(r))) + '</span>']);

    var altTotal = Math.max(0, (S.molGroups.get(r[3]) || []).length - 1);
    var metaParts = [];
    if (sci) metaParts.push('<span class="ltr">' + esc(prettySci(sci)) + '</span>');
    if (r[9]) metaParts.push('<span class="ltr">' + esc(r[9]) + '</span>');
    if (r[10]) metaParts.push('<span class="pk"><span class="num">' + r[10] + '</span> ' + esc(unitWord(r)) + '</span>');
    var metaLine = metaParts.length ? '<div class="dp-line">' + metaParts.join('<span class="mdot"></span>') + '</div>' : '';
    var inCmp = cmpHas(i);
    var html = '<div class="summary">' +
      '<div class="sm-kick">صفحة الدواء</div>' +
      '<h1 class="dp-name">' + esc(arName(r)) + '</h1>' +
      '<div class="dp-en ltr">' + esc(r[0]) + '</div>' +
      metaLine +
      '<a class="img-link" href="https://www.google.com/search?tbm=isch&amp;q=' + encodeURIComponent(imgQuery(r)) +
      '" target="_blank" rel="noopener noreferrer"><span>صور الدواء</span><span class="il-src">على جوجل</span></a>' +
      '<div class="dp-acts">' +
      '<button type="button" class="act-btn' + (isFav(i) ? ' on' : '') + '" data-fav="' + i + '">' + ICON_BOOK +
      '<span>' + (isFav(i) ? 'محفوظ' : 'حفظ') + '</span></button>' +
      '<button type="button" class="act-btn" data-share="' + i + '">' + ICON_SHARE + '<span>مشاركة</span></button>' +
      '<button type="button" class="act-btn' + (inCmp ? ' on' : '') + '" data-cmp="' + i + '">' + ICON_CMP +
      '<span>' + (inCmp ? 'في المقارنة' : 'قارن') + '</span></button>' +
      (REPORT_ENDPOINT ? '<button type="button" class="act-btn" data-rep="' + i + '">' + ICON_FLAG + '<span>السعر غلط؟</span></button>' : '') +
      '</div>' +
      (REPORT_ENDPOINT ? repPanelHtml(i) : '') +
      cmpTrayHtml() +
      '<div class="sm-price">' +
      '<div class="sm-p num">' + money(r[7]) + '<i>ج.م</i></div>' +
      (hasUnitLine(r) ? '<div class="sm-side"><span class="k">سعر الوحدة</span><b class="v num">' + perUnit(r[11]) + ' ج.م</b><span class="cap">لكل ' + esc(r[12]) + '</span></div>' : '') +
      '</div>' +
      '<div class="sm-stats">' +
      (r[10] ? '<div><svg viewBox="0 0 24 24"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/><path d="M4 7.5l8 4.5 8-4.5"/><path d="M12 12v9"/></svg><span class="k">العبوة</span><span class="v num">' + r[10] + ' ' + esc(unitWord(r)) + '</span></div>' : '') +
      '<div><svg viewBox="0 0 24 24"><path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 13l9 5 9-5"/></svg><span class="k">البدائل</span><span class="v num">' + altTotal + '</span></div>' +
      '<div><svg viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M8 3v4M16 3v4M3.5 10h17"/></svg><span class="k">آخر تحديث</span><span class="v">' + esc(priceAsOfLabel()) + '</span></div>' +
      '</div>' +
      '</div>' +
      updLineHtml() +
      molBtnHtml(r) +
      courseHtml(i) +
      '<div class="facts">' + facts.map(function (f) {
        return '<dl class="fact"><dt>' + f[0] + '</dt><dd>' + f[1] + '</dd></dl>';
      }).join('') + '</div>' +
      warnHtml();

    if (sci && (S.molGroups.get(r[3]) || []).length > 1) {
      var list = S.molGroups.get(r[3]);
      var groups = buildGroups(list, i);
      var total = list.length - 1;
      html += '<div class="sec-t">البدائل بنفس المادة الفعالة · ' + total + ' دواء</div>' + sortBarHtml();
      groups.forEach(function (g) {
        html += '<div class="grp" style="margin-top:10px"><div class="grp-h"><span class="gt">' +
          esc(S.forms[g.form] || S.forms.other) + '</span>' +
          (g.strength ? '<span class="gs ltr">' + esc(g.strength) + '</span>' : '<span class="gs">تركيز غير محدد</span>') +
          (g.comparable ? '' : '<span class="gu">مرجعي — مش مقارنة سعر</span>') +
          '<span class="gc">' + g.items.length + '</span></div>' + altListHtml(g, i) + '</div>';
      });
    } else {
      html += '<div class="note quiet" style="margin-top:14px">لا تتوفر بدائل مسجلة بنفس المادة الفعالة لهذا الدواء في القاعدة.</div>';
    }

    var fam = familyOf(r);
    if (fam) {
      html += '<div class="sec-t">من نفس العائلة الدوائية · ' + esc(fam.ar) + ' · ' + fam.total + ' دواء</div>' +
        altListHtml({ items: fam.items, byUnit: fam.byUnit, comparable: false }, null) +
        '<div class="note quiet">مرجعي فقط: أدوية بتستخدم في نفس الحالة' + (fam.narrow ? ' وبنفس الشكل' : '') +
        ' بس بتركيبات مختلفة — مش بدائل مباشرة، ومش مقارنة سعر. مرتبة أبجديًا، مش بالسعر. ' +
        (fam.total > fam.items.length ? 'معروض ' + fam.items.length + ' من ' + fam.total + '. ' : '') +
        'راجع الطبيب أو الصيدلي.</div>';
    }

    view.innerHTML = html;
    document.title = arName(r) + ' — دليل الدوا';
    window.scrollTo(0, 0);
  }

  var UNIT_WORDS = { 'قرص': 'قرص', 'كبسولة': 'كبسولة', 'كيس': 'كيس', 'لبوسة': 'لبوسة', 'أمبول': 'أمبول', 'لاصقة': 'لاصقة', 'مل': 'مل', 'جم': 'جم' };
  function unitWord(r) { return UNIT_WORDS[r[12]] || ''; }

  function renderNotFound() {
    view.innerHTML = '<div class="empty"><div class="e-t">الصفحة غير موجودة</div>' +
      '<div style="margin-top:8px"><a href="#/" style="color:var(--accent)">ارجع للبحث</a></div></div>';
  }


  /* ---------- local storage: favourites and recent searches ---------- */
  var LS_FAV = 'dawa.fav.v1', LS_REC = 'dawa.recent.v1', LS_CMP = 'dawa.cmp.v1', LS_FAVP = 'dawa.favprice.v1',
      LS_COURSE = 'dawa.course.v1';

  function lsGet(k, dflt) {
    try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : dflt; } catch (e) { return dflt; }
  }
  function lsSet(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {}
  }
  function favList() {
    var a = lsGet(LS_FAV, []);
    if (!Array.isArray(a)) return [];
    return a.filter(function (i) { return typeof i === 'number' && !!row(i); });
  }
  function isFav(i) { return favList().indexOf(i) >= 0; }
  function toggleFav(i) {
    var a = favList(), k = a.indexOf(i);
    if (k >= 0) a.splice(k, 1); else a.unshift(i);
    a = a.slice(0, 60);
    lsSet(LS_FAV, a);
    var pm = favPrices();
    if (a.indexOf(i) >= 0) pm[i] = row(i)[7]; else delete pm[i];
    lsSet(LS_FAVP, pm);
    return a.indexOf(i) >= 0;
  }

  /* سعر كل دواء محفوظ وقت ما اتحفظ — عشان نبلّغ لو السعر اتغير بعد كده.
     كله على الجهاز، مفيش سيرفر ولا حساب. */
  function favPrices() {
    var o = lsGet(LS_FAVP, {});
    return (o && typeof o === 'object' && !Array.isArray(o)) ? o : {};
  }
  function syncFavPrices() {
    var favs = favList(), pm = favPrices(), changed = false, ch = [];
    Object.keys(pm).forEach(function (k) {
      if (favs.indexOf(Number(k)) < 0) { delete pm[k]; changed = true; }
    });
    favs.forEach(function (i) {
      var p = row(i)[7];
      var prev = pm[i];
      if (typeof prev === 'number' && isFinite(p) && Math.abs(prev - p) >= 0.01) ch.push({ i: i, from: prev, to: p });
      if (prev !== p) { pm[i] = p; changed = true; }
    });
    if (changed) lsSet(LS_FAVP, pm);
    S.priceChanges = ch;
  }
  function recentList() {
    var a = lsGet(LS_REC, []);
    if (!Array.isArray(a)) return [];
    return a.filter(function (q) { return typeof q === 'string' && q; }).slice(0, 10);
  }
  function pushRecent(q) {
    q = (q || '').trim();
    if (!q) return;
    var a = recentList().filter(function (x) { return x !== q; });
    a.unshift(q);
    lsSet(LS_REC, a.slice(0, 10));
  }

  /* ---------- categories from the real classification field ---------- */
  /* the dataset stores the classification as a dotted hierarchy, e.g.
     ANTIBIOTIC.CEPHALOSPORIN.THIRD-GENERATION. The first segment is used as the
     entry point, so nothing is renamed or regrouped by hand. */
  var CAT_AR = {
    'SKIN CARE': 'العناية بالبشرة',
    'HAIR CARE': 'العناية بالشعر',
    'MULTIVITAMIN': 'فيتامينات متعددة',
    'ANTINEOPLASTIC': 'أدوية الأورام',
    'IRON SUPPLEMENT': 'مكملات الحديد',
    'PSYCHIATRIC': 'أدوية نفسية',
    'ANTIBIOTIC': 'مضادات حيوية',
    'PEPTIC ULCER': 'قرحة المعدة',
    'MASSAGE CREAM': 'كريمات تدليك',
    'DIETARY SUPPLEMENT': 'مكملات غذائية',
    'NSAID': 'مضادات التهاب غير ستيرويدية',
    'ANTIHYPERLIPIDEMIC': 'خافضات الدهون',
    'CALCIUM SUPPLEMENT': 'مكملات الكالسيوم',
    'SUN BLOCK': 'واقيات الشمس',
    'ORAL CARE': 'العناية بالفم',
    'ANTI-HISTAMINE': 'مضادات الهيستامين',
    'ANTI-EPILEPTIC': 'مضادات الصرع',
    'ANTIDIABETIC': 'أدوية السكري',
    'ANTI-DIABETIC': 'أدوية السكري',
    'ANTI-HYPERTENSIVE': 'خافضات الضغط',
    'PENICILLINS': 'بنسلينات',
    'ANTIFUNGALS': 'مضادات الفطريات',
    'CARDIOVASCULAR': 'أدوية القلب والأوعية',
    'RESPIRATORY': 'أدوية الجهاز التنفسي',
    'ANALGESIC': 'مسكنات',
    'ANTIFUNGAL': 'مضادات الفطريات',
    'ANTIVIRAL': 'مضادات الفيروسات',
    'CORTICOSTEROID': 'كورتيزون',
    'ANTIHYPERTENSIVE': 'خافضات الضغط',
    'VITAMIN': 'فيتامينات',
    'PROBIOTIC': 'بروبيوتيك',
    'ANTIHISTAMINE': 'مضادات الحساسية',
    'ANTIPARASITIC': 'مضادات الطفيليات',
    'GASTROINTESTINAL': 'أدوية الجهاز الهضمي',
    'OPHTHALMIC': 'قطرة عيون',
    'OTIC': 'قطرة أذن',
    'HORMONE': 'هرمونات',
    'THYROID': 'أدوية الغدة الدرقية',
    'ANTICOAGULANT': 'مضادات التجلط',
    'DIURETIC': 'مدرات بول',
    'BRONCHODILATOR': 'موسعات شعب',
    'ANTITUSSIVE': 'أدوية الكحة',
    'ANTIEMETIC': 'مضادات القيء',
    'LAXATIVE': 'ملينات',
    'ANTIDIARRHEAL': 'مضادات الإسهال',
    'ANTI-VIRAL': 'مضادات الفيروسات',
    'ANTI-RHEUMATIC': 'أدوية الروماتيزم',
    'SEXUAL TONIC': 'مقويات جنسية',
    'GLUCOCORTICOID': 'كورتيكوستيرويدات',
    'WEIGHT LOSS': 'أدوية إنقاص الوزن',
    'VITAMIN D': 'فيتامين د',
    'STERILE SOLUTION': 'محاليل معقمة',
    'COUGH PRODUCTS': 'أدوية الكحة',
    'COLD PRODUCTS': 'أدوية البرد',
    'ANTI-ACNE': 'علاج حب الشباب',
    'VAGINAL CARE': 'العناية المهبلية',
    'ANTIOXIDANT': 'مضادات الأكسدة',
    'ANTISEPTIC': 'مطهرات',
    'ANTIPLATLET': 'مضادات الصفائح',
    'WHITENING TOPICAL': 'تفتيح البشرة',
    'MASSAGE': 'مساج',
    'MASSAGE GEL': 'جل تدليك',
    'MOISTURIZING TOPICAL': 'مرطبات البشرة'
  };

  function catTop(v) { var k = String(v).indexOf('.'); return k > 0 ? String(v).slice(0, k) : String(v); }

  /* تصنيفات البيانات فيها نسخ مكررة من نفس المفهوم: جمع/إفراد، شرطة أو مسافة،
     حروف كبيرة/صغيرة. بنجمعها في تصنيف واحد بعدّ حقيقي واحد، من غير أي إعادة تسمية
     للمفهوم نفسه. */
  function catNorm(k) {
    return String(k).toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '')
      .replace(/s$/, '');
  }

  var catCache = null;
  function categories() {
    if (catCache) return catCache;
    var m = new Map();
    S.rows.forEach(function (r) {
      var v = clsOf(r);
      if (!v) return;
      v = String(v).trim();
      if (!v || v === '.') return;
      var k = catTop(v).trim();
      if (!k || k === '.') return;
      var g = catNorm(k);
      if (!g) return;
      var e = m.get(g);
      if (!e) { e = { key: k, n: 0, forms: new Map() }; m.set(g, e); }
      e.n += 1;
      e.forms.set(k, (e.forms.get(k) || 0) + 1);
    });
    catCache = [];
    m.forEach(function (e, g) {
      /* الاسم المعروض = أكتر صيغة موجودة في البيانات، من غير أي تعديل عليها */
      var bestK = e.key, bestN = -1;
      e.forms.forEach(function (cnt, k) { if (cnt > bestN) { bestN = cnt; bestK = k; } });
      var ar = CAT_AR[bestK];
      if (!ar) { e.forms.forEach(function (cnt, k) { if (!ar && CAT_AR[k]) ar = CAT_AR[k]; }); }
      catCache.push({ key: bestK, n: e.n, ar: ar || '', forms: Array.from(e.forms.keys()) });
    });
    catCache.sort(function (a, b) { return b.n - a.n || a.key.localeCompare(b.key); });
    return catCache;
  }

  /* ---------- counters: بقت واحدة بس لكل زيارة ----------
     طلب Workers المجاني مشترك بين كل الـ workers على الحساب، فبنلم كل أحداث
     الزيارة في الذاكرة ونبعتها في طلب واحد عند نهاية الزيارة أو لما الصفحة تتخبى.
     لو الشبكة فشلت بنسكت تمامًا، من غير أي إعادة محاولة. */
  var CNT = {}, CNT_SENT = false;
  function countEvent(ev, n) {
    if (!COUNT_ENDPOINT || !ev) return;
    CNT[ev] = Math.min(500, (CNT[ev] || 0) + (n || 1));
  }
  function flushCounts() {
    if (CNT_SENT || !COUNT_ENDPOINT) return;
    var keys = Object.keys(CNT);
    if (!keys.length) return;
    CNT_SENT = true;
    var body = JSON.stringify({ counts: CNT });
    CNT = {};
    try {
      if (navigator.sendBeacon) {
        /* text/plain = طلب بسيط من غير preflight */
        if (navigator.sendBeacon(COUNT_ENDPOINT, new Blob([body], { type: 'text/plain;charset=UTF-8' }))) return;
      }
    } catch (e) {}
    try {
      fetch(COUNT_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: body,
        keepalive: true,
        credentials: 'omit'
      }).catch(function () {});
    } catch (e) {}
  }
  document.addEventListener('visibilitychange', function () { if (document.hidden) flushCounts(); });
  window.addEventListener('pagehide', flushCounts);

  /* ---------- course reminder (antibiotics, on this device only) ---------- */
  var COURSE_RE = /ANTIBIOTIC|PENICILLIN|CEPHALOSPORIN|MACROLIDE|QUINOLONE|TETRACYCLINE|AMINOGLYCOSIDE|SULFONAMIDE|NITROFURANTOIN|ANTI-?TUBERCUL|ANTI-?BACTERIAL/i;
  function isAntibiotic(r) { return COURSE_RE.test(clsOf(r) || ''); }
  function courses() {
    var a = lsGet(LS_COURSE, []);
    if (!Array.isArray(a)) return [];
    return a.filter(function (c) { return c && typeof c.i === 'number' && c.start && c.days && row(c.i); });
  }
  function setCourses(a) { lsSet(LS_COURSE, a.slice(0, 12)); }
  function courseFor(i) {
    var a = courses();
    for (var k = 0; k < a.length; k++) { if (a[k].i === i) return a[k]; }
    return null;
  }
  function courseState(c) {
    var t0 = Date.parse(c.start);
    if (!isFinite(t0)) return null;
    var d0 = new Date(t0); d0.setHours(0, 0, 0, 0);
    var now = new Date(); now.setHours(0, 0, 0, 0);
    var day = Math.round((now - d0) / 86400000) + 1;
    var left = c.days - day + 1;
    return { day: day, left: left, done: left <= 0 };
  }
  function courseHtml(i) {
    var r = row(i);
    if (!isAntibiotic(r)) return '';
    var c = courseFor(i);
    var h = '<div class="sec-t">تذكير بالكورس</div>';
    if (c) {
      var st = courseState(c);
      h += '<div class="course-on"><div class="co-t">' + esc(arName(r)) + '</div>' +
        '<div class="co-s">' + (st && st.done ? 'الكورس خلص (' + c.days + ' أيام).' :
          (st ? 'يوم ' + st.day + ' من ' + c.days + ' · فاضل ' + st.left + ' يوم' : '')) + '</div>' +
        '<button type="button" class="ct-x" data-coursedel="' + i + '">مسح التذكير</button></div>';
    } else {
      h += '<div class="course-box"><div class="cb-k">الكورس كام يوم؟</div>' +
        '<div class="chips">' + [3, 5, 7, 10, 14].map(function (d) {
          return '<button type="button" class="chip" data-coursedays="' + d + '" data-coursei="' + i + '">' + d + ' أيام</button>';
        }).join('') + '</div>' +
        '<div class="cb-note">تذكير شخصي بالتواريخ اللي اخترتها انت. على الجهاز بس، من غير إشعارات ولا حساب. ' +
        'مش نصيحة طبية — اتبع تعليمات الطبيب أو الصيدلي.</div></div>';
    }
    return h;
  }

  /* ---------- share ---------- */
  function shareDrug(i) {
    var r = row(i);
    if (!r) return;
    var name = arName(r);
    var text = name + ' — ' + money(r[7]) + ' ج.م';
    var url = location.href;
    if (navigator.share) {
      navigator.share({ title: name, text: text, url: url }).catch(function () {});
      return;
    }
    window.open('https://wa.me/?text=' + encodeURIComponent(text + '\n' + url), '_blank', 'noopener');
  }

  /* ---------- compare two drugs ---------- */
  function cmpSel() {
    var a = lsGet(LS_CMP, []);
    if (!Array.isArray(a)) return [];
    return a.filter(function (i) { return typeof i === 'number' && !!row(i); }).slice(0, 2);
  }
  function cmpHas(i) { return cmpSel().indexOf(i) >= 0; }
  function cmpToggle(i) {
    var a = cmpSel();
    var k = a.indexOf(i);
    if (k >= 0) a.splice(k, 1);
    else { a.push(i); if (a.length > 2) a.shift(); }
    lsSet(LS_CMP, a);
    return a;
  }
  function cmpTrayHtml() {
    var a = cmpSel();
    if (!a.length) return '';
    if (a.length === 1) {
      return '<div class="cmp-tray"><div class="ct-t">في المقارنة: <b>' + esc(arName(row(a[0]))) + '</b></div>' +
        '<div class="ct-h">افتح أي دوا تاني واضغط «قارن»</div>' +
        '<button type="button" class="ct-x" data-cmpclear="1">مسح</button></div>';
    }
    return '<div class="cmp-tray"><div class="ct-t">' + esc(arName(row(a[0]))) + ' <span class="ct-vs">↔</span> ' + esc(arName(row(a[1]))) + '</div>' +
      '<div class="ct-acts"><a class="ct-go" href="#/cmp/' + a[0] + '/' + a[1] + '">قارن الاتنين</a>' +
      '<button type="button" class="ct-x" data-cmpclear="1">مسح</button></div></div>';
  }

  function renderCompare(ia, ib) {
    var ra = row(ia), rb = row(ib);
    if (!ra || !rb) { renderNotFound(); return; }
    var pa = ra[7], pb = rb[7];
    function fsLabel(r) {
      var f = formLabel(r) || '';
      var st = (r[9] || '').trim();
      if (!f && !st) return 'غير محدد';
      return (f ? esc(f) : '') + (st ? ' <span class="ltr">' + esc(st) + '</span>' : '');
    }
    var sameShape = !!ra[8] && ra[8] === rb[8] && !!(ra[9] || '').trim() && (ra[9] || '').trim() === (rb[9] || '').trim();
    var verdict;
    if (isFinite(pa) && isFinite(pb) && Math.abs(pa - pb) >= 0.01) {
      var cheaper = pa < pb ? ra : rb;
      var gap = Math.abs(pa - pb);
      var packNote = (ra[10] && rb[10] && ra[10] !== rb[10])
        ? '<span class="cv-note">العبوة مختلفة (' + ra[10] + ' مقابل ' + rb[10] + ') — قارن سعر الوحدة تحت.</span>' : '';
      if (sameShape) {
        verdict = '<div class="cmp-verdict"><b>' + esc(arName(cheaper)) + '</b> أرخص بـ <b class="num">' + money(gap) + ' ج.م</b>' +
          '<span class="cv-note">نفس الشكل ونفس التركيز، فالمقارنة سعرية بين منتجين متكافئين في الشكل والتركيز.</span>' + packNote + '</div>';
      } else {
        verdict = '<div class="cmp-verdict warn"><b>مقارنة سعر بس.</b> <b>' + esc(arName(cheaper)) + '</b> أرخص بـ <b class="num">' + money(gap) + ' ج.م</b>' +
          '<span class="cv-note">الشكل أو التركيز مختلف: ' + esc(arName(ra)) + ' — ' + fsLabel(ra) + ' مقابل ' + esc(arName(rb)) + ' — ' + fsLabel(rb) +
          '. يعني مش بديل مباشر لبعض، والسعر لوحده مش معناه إنهم بيتساووا.</span>' + packNote + '</div>';
      }
    } else {
      verdict = '<div class="cmp-verdict">السعرين زي بعض في البيانات.</div>';
    }
    function cell(html) { return '<div class="v">' + html + '</div>'; }
    function cmpRow(k, a, b) {
      return '<div class="cmp-row"><div class="k">' + k + '</div>' + cell(a) + cell(b) + '</div>';
    }
    function nameCell(r, i) {
      var sub = [];
      if (r[9]) sub.push('<span class="ltr">' + esc(r[9]) + '</span>');
      if (r[10]) sub.push('<span class="num">' + r[10] + '</span> ' + esc(unitWord(r)));
      return '<a class="cn" href="#/d/' + i + '">' + esc(arName(r)) + '</a>' +
        (sub.length ? '<div class="cp">' + sub.join(' · ') + '</div>' : '') +
        '<div class="cb ltr">' + esc(r[0]) + '</div>';
    }
    function altCount(r) { return Math.max(0, (S.molGroups.get(r[3]) || []).length - 1); }
    var rows = '';
    rows += cmpRow('السعر', '<b class="num">' + money(pa) + '</b> ج.م', '<b class="num">' + money(pb) + '</b> ج.م');
    rows += cmpRow('سعر الوحدة',
      hasUnitLine(ra) ? '<span class="num">' + perUnit(ra[11]) + '</span> / ' + esc(ra[12]) : '—',
      hasUnitLine(rb) ? '<span class="num">' + perUnit(rb[11]) + '</span> / ' + esc(rb[12]) : '—');
    rows += cmpRow('العبوة',
      ra[10] ? '<span class="num">' + ra[10] + '</span> ' + esc(unitWord(ra)) : '—',
      rb[10] ? '<span class="num">' + rb[10] + '</span> ' + esc(unitWord(rb)) : '—');
    rows += cmpRow('الشكل والتركيز',
      esc(formLabel(ra)) + (ra[9] ? ' · <span class="ltr">' + esc(ra[9]) + '</span>' : ''),
      esc(formLabel(rb)) + (rb[9] ? ' · <span class="ltr">' + esc(rb[9]) + '</span>' : ''));
    rows += cmpRow('المادة الفعالة',
      '<span class="ltr">' + esc(prettySci(sciOf(ra)) || '—') + '</span>',
      '<span class="ltr">' + esc(prettySci(sciOf(rb)) || '—') + '</span>');
    rows += cmpRow('الشركة',
      '<span class="ltr">' + esc(mfrOf(ra) || '—') + '</span>',
      '<span class="ltr">' + esc(mfrOf(rb) || '—') + '</span>');
    rows += cmpRow('التصنيف',
      '<span class="ltr">' + esc(prettyCls(clsOf(ra)) || '—') + '</span>',
      '<span class="ltr">' + esc(prettyCls(clsOf(rb)) || '—') + '</span>');
    rows += cmpRow('البدائل',
      '<span class="num">' + altCount(ra) + '</span>',
      '<span class="num">' + altCount(rb) + '</span>');
    var html = '<div class="dp-top"><h1 class="dp-name">مقارنة دوائين</h1>' +
      '<div class="dp-en">الأسعار من بيانات ' + esc(priceAsOfLabel()) + '</div>' +
      '<a class="back" href="#/d/' + ib + '"><svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg> رجوع للدواء</a></div>' +
      verdict +
      '<div class="cmp-card"><div class="cmp-row cmp-names"><div class="k">الدواء</div>' +
      cell(nameCell(ra, ia)) + cell(nameCell(rb, ib)) + '</div>' + rows + '</div>' +
      '<div class="note quiet">المقارنة على السعر المعروض في البيانات، ولو حجم العبوة مختلف يبقى المرجع سعر الوحدة. ' +
      'السعر الرسمي هو المطبوع على العلبة.</div>' +
      '<div class="cmp-foot"><button type="button" class="ct-x" data-cmpclear="1">مسح المقارنة</button></div>';
    view.innerHTML = html;
    document.title = 'مقارنة: ' + arName(ra) + ' و' + arName(rb) + ' — دليل الدوا';
    window.scrollTo(0, 0);
  }

  var ICON_BOOK = '<svg viewBox="0 0 24 24"><path d="M6 4h12v16l-6-4-6 4V4z"/></svg>';
  var ICON_CMP = '<svg viewBox="0 0 24 24"><rect x="3.5" y="4.5" width="17" height="15" rx="2.4"/><path d="M12 4.5v15"/></svg>';
  var ICON_FLAG = '<svg viewBox="0 0 24 24"><path d="M6 21V4"/><path d="M6 4.5h11l-2.2 4 2.2 4H6"/></svg>';
  var ICON_SHARE = '<svg viewBox="0 0 24 24"><path d="M12 16V4"/><path d="M8 8l4-4 4 4"/><path d="M5 14v5a1 1 0 001 1h12a1 1 0 001-1v-5"/></svg>';

  var catAll = false;

  function homeExtras() {
    var out = '';
    var favs = favList();
    out += '<div class="sec-t">المفضلة</div>';
    if (favs.length) {
      out += '<div class="list">' + favs.slice(0, 8).map(function (i) {
        var r = row(i);
        return '<div class="fav-row"><a class="fr-n" href="#/d/' + i + '">' + esc(arName(r)) + '</a>' +
          '<span class="fr-p num">' + money(r[7]) + ' ج.م</span>' +
          '<button type="button" class="fr-x" data-unfav="' + i + '" aria-label="شيل من المفضلة">&times;</button></div>';
      }).join('') + '</div>';
    } else {
      out += '<div class="empty-line">لسه مفيش دوا محفوظ. افتح أي دوا واضغط «حفظ» وهتلاقيه هنا.</div>';
    }

    var ch = S.priceChanges || [];
    if (ch.length) {
      out += '<div class="sec-t">تغيّر سعرها</div><div class="list">' + ch.map(function (c) {
        var r = row(c.i);
        var up = c.to > c.from;
        return '<a class="pc-row" href="#/d/' + c.i + '">' +
          '<span class="pc-n">' + esc(arName(r)) + '</span>' +
          '<span class="pc-d num">كان ' + money(c.from) + ' · بقى ' + money(c.to) + ' ج.م</span>' +
          '<span class="pc-t ' + (up ? 'up' : 'down') + '">' + (up ? 'زاد' : 'قل') + '</span></a>';
      }).join('') + '</div>' +
      '<div class="cat-note">الفرق بين سعر النهاردة والسعر اللي كان وقت ما حفظت الدوا. السعر مش بيتغير في التطبيق لوحده.</div>';
    }

    var cs = courses();
    if (cs.length) {
      out += '<div class="sec-t">الكورسات</div><div class="list">' + cs.map(function (c) {
        var r2 = row(c.i);
        if (!r2) return '';
        var st = courseState(c);
        return '<a class="pc-row" href="#/d/' + c.i + '">' +
          '<span class="pc-n">' + esc(arName(r2)) + '</span>' +
          '<span class="pc-d num">' + (st && st.done ? 'خلص' : (st ? 'يوم ' + st.day + ' من ' + c.days : '')) + '</span>' +
          '<span class="pc-t ' + (st && st.done ? 'down' : 'up') + '">' + (st && st.done ? 'خلص' : (st ? 'فاضل ' + st.left : '')) + '</span></a>';
      }).join('') + '</div>' +
      '<div class="cat-note">تذكير شخصي محفوظ على الجهاز بس، ومش بيبعت إشعارات. مش نصيحة طبية.</div>';
    }

    var rec = recentList();
    if (rec.length) {
      out += '<div class="sec-t">آخر بحث</div><div class="chips">' +
        rec.slice(0, 8).map(function (q) { return '<button class="chip" data-q="' + esc(q) + '">' + esc(q) + '</button>'; }).join('') +
        '</div>';
    }

    var cats = categories();
    var show = catAll ? cats.slice(0, 40) : cats.slice(0, 12);
    out += '<div class="sec-t">تصفح حسب التصنيف</div><div class="cat-grid">' +
      show.map(function (c) {
        var mapped = !!c.ar;
        var ar = c.ar || c.key;
        return '<a class="cat-card" href="#/t/' + encodeURIComponent(c.key) + '">' +
          '<div class="cc-ar' + (mapped ? '' : ' raw') + '">' + esc(ar) + '</div>' +
          (mapped ? '<div class="cc-en ltr">' + esc(c.key) + '</div>' : '') +
          '<div class="cc-n num"><b>' + c.n.toLocaleString('en-US') + '</b> دواء</div></a>';
      }).join('') + '</div>' +
      (cats.length > 12 ? '<button type="button" class="cat-more" data-catmore="1">' +
        (catAll ? 'أقل' : 'المزيد من التصنيفات') + '</button>' : '') +
      '<div class="cat-note">المعروض ' + show.length + ' من ' + cats.length + ' تصنيف فيها أدوية فعلًا، مرتبة بعدد الأدوية. الاسم مكتوب زي ما هو مسجل في البيانات.</div>';
    return out;
  }

  function renderCat(key) {
    var list = [];
    S.rows.forEach(function (r, i) {
      var v = clsOf(r);
      if (!v) return;
      v = String(v).trim();
      if (!v || v === '.') return;
      if (catNorm(catTop(v).trim()) === catNorm(key)) list.push(i);
    });
    if (!list.length) { renderNotFound(); return; }
    list.sort(function (a, b) { return row(a)[7] - row(b)[7]; });
    var catEntry = null;
    var cs = categories();
    for (var ck = 0; ck < cs.length; ck++) { if (catNorm(cs[ck].key) === catNorm(key)) { catEntry = cs[ck]; break; } }
    var mapped = !!(catEntry && catEntry.ar);
    var label = (catEntry && catEntry.ar) || (CAT_AR[key] || key);
    var html = '<div class="cat-head">' +
      (mapped ? '<div class="ch-ar">' + esc(label) + '</div><div class="ch-en ltr">' + esc(key) + '</div>'
              : '<div class="ch-raw">' + esc(key) + '</div>') + '</div>' +
      '<div class="res-head"><span class="c"><span class="num">' + list.length.toLocaleString('en-US') + '</span> دواء</span>' +
      '<span class="c">مرتّبة بالسعر</span></div>' +
      '<div class="list">' + list.slice(0, MAX_ROWS).map(function (i) { return rowHtml(i); }).join('') +
      (list.length > MAX_ROWS ? '<div class="more">بتعرض أول ' + MAX_ROWS + ' من ' + list.length + ' — ضيّق بالبحث</div>' : '') +
      '</div>' +
      '<div class="note quiet">التصنيف زي ما هو مسجل في بيانات هيئة الدواء، من غير أي إعادة تسمية.</div>';
    view.innerHTML = html;
    document.title = label + ' — دليل الدوا';
    window.scrollTo(0, 0);
  }

  /* ---------- routing ---------- */

  function go(hash) {
    if (location.hash === hash) { route(); return; }
    location.hash = hash;
  }

  function route() {
    if (!S.ready) return;
    var h = location.hash.replace(/^#/, '') || '/';
    var sm = h.match(/[?&]sort=(alpha|price)/);
    if (sm) S.sort = sm[1];
    h = h.split('?')[0];
    var parts = h.split('/').filter(function (x) { return x !== ''; });
    if (parts[0] === 'd' && parts[1] != null) {
      renderDrug(parseInt(parts[1], 10));
    } else if (parts[0] === 'm' && parts[1] != null) {
      renderMolecule(parseInt(parts[1], 10));
    } else if (parts[0] === 'c' && parts[1] != null) {
      renderCompany(decodeURIComponent(parts.slice(1).join('/')));
    } else if (parts[0] === 't' && parts[1] != null) {
      renderCat(decodeURIComponent(parts.slice(1).join('/')));
    } else if (parts[0] === 'cmp' && parts[1] != null && parts[2] != null) {
      renderCompare(parseInt(parts[1], 10), parseInt(parts[2], 10));
    } else if (parts[0] === 's' && parts[1] != null) {
      var q = decodeURIComponent(parts.slice(1).join('/'));
      qInput.value = q;
      syncDir(q);
      renderSearch(q);
    } else {
      renderHome();
    }
  }

  /* ---------- input ---------- */

  var tId = null;

  function syncDir(v) {
    qInput.dir = v && !/[\u0600-\u06FF]/.test(v) ? 'ltr' : 'rtl';
  }

  qInput.addEventListener('input', function () {
    var v = qInput.value.trim();
    syncDir(v);
    qClear.hidden = !v;
    clearTimeout(tId);
    tId = setTimeout(function () {
      if (!S.ready) return;
      if (!v) { go('#/'); return; }
      var hash = '#/s/' + encodeURIComponent(v);
      history.replaceState(null, '', hash);
      renderSearch(v);
    }, 130);
  });

  qInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { qInput.blur(); }
    if (e.key === 'Escape') { qInput.value = ''; qClear.hidden = true; go('#/'); }
  });

  qClear.addEventListener('click', function () {
    qInput.value = '';
    qClear.hidden = true;
    go('#/');
    qInput.focus();
  });

  view.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('[data-sort]') : null;
    if (!b) return;
    var v = b.getAttribute('data-sort');
    if (v === S.sort) return;
    S.sort = v;
    var y = window.scrollY;
    var base = (location.hash.split('?')[0]) || '#/';
    history.replaceState(null, '', base + '?sort=' + v);
    route();
    window.scrollTo(0, y);
  });

  view.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('a.row')) countEvent('result_click');
    if (t.closest('a.alt')) countEvent('alt_click');
    var chip = t.closest('[data-q]');
    if (chip) {
      var v = chip.getAttribute('data-q');
      qInput.value = v;
      syncDir(v);
      qInput.focus();
      go('#/s/' + encodeURIComponent(v));
      return;
    }
    var fb = t.closest('[data-f]');
    if (fb) {
      var k = fb.getAttribute('data-f');
      S.filtOpen = S.filtOpen === k ? null : k;
      renderSearch(S.filtQ);
      return;
    }
    if (t.closest('[data-fclear]')) {
      S.filt = { mols: [], pmin: null, pmax: null };
      S.filtOpen = null;
      renderSearch(S.filtQ);
      return;
    }
    if (t.closest('[data-apply-price]')) { applyPrice(); return; }
  });

  view.addEventListener('input', function (e) {
    var t = e.target;
    if (!t || !t.id) return;
    if (t.id === 'fmol') { filterMolList(t.value); return; }
    if (t.id === 'pmin' || t.id === 'pmax') { syncPrice(); return; }
  });

  view.addEventListener('change', function (e) {
    var t = e.target;
    if (!t || !t.hasAttribute || !t.hasAttribute('data-mol')) return;
    var k = t.getAttribute('data-mol');
    var i = S.filt.mols.indexOf(k);
    if (t.checked && i < 0) S.filt.mols.push(k);
    if (!t.checked && i >= 0) S.filt.mols.splice(i, 1);
    renderSearch(S.filtQ);
  });

  view.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    var fb = t.closest('[data-fav]');
    if (fb) {
      var on = toggleFav(parseInt(fb.getAttribute('data-fav'), 10));
      if (on) countEvent('fav');
      fb.classList.toggle('on', on);
      var sp = fb.querySelector('span');
      if (sp) sp.textContent = on ? 'محفوظ' : 'حفظ';
      return;
    }
    var sb = t.closest('[data-share]');
    if (sb) { countEvent('share'); shareDrug(parseInt(sb.getAttribute('data-share'), 10)); return; }
    var ub = t.closest('[data-unfav]');
    if (ub) {
      toggleFav(parseInt(ub.getAttribute('data-unfav'), 10));
      renderHome();
      return;
    }
    if (t.closest('[data-catmore]')) { catAll = !catAll; renderHome(); return; }
    var cb = t.closest('[data-cmp]');
    if (cb) {
      var ci = parseInt(cb.getAttribute('data-cmp'), 10);
      var sel = cmpToggle(ci);
      cb.classList.toggle('on', sel.indexOf(ci) >= 0);
      var csp = cb.querySelector('span');
      if (csp) csp.textContent = sel.indexOf(ci) >= 0 ? 'في المقارنة' : 'قارن';
      route();
      return;
    }
    if (t.closest('[data-cmpclear]')) { lsSet(LS_CMP, []); route(); return; }
    var rb = t.closest('[data-rep]');
    if (rb) {
      var rp = document.getElementById('rep-' + rb.getAttribute('data-rep'));
      if (rp) { rp.hidden = !rp.hidden; if (!rp.hidden) { var pi = rp.querySelector('[data-rep-price]'); if (pi) pi.focus(); } }
      return;
    }
    var cday = t.closest('[data-coursedays]');
    if (cday) {
      var cdi = parseInt(cday.getAttribute('data-coursei'), 10);
      var cdd = parseInt(cday.getAttribute('data-coursedays'), 10);
      var cl = courses().filter(function (x) { return x.i !== cdi; });
      cl.unshift({ i: cdi, start: new Date().toISOString().slice(0, 10), days: cdd });
      setCourses(cl);
      route();
      return;
    }
    var cdel = t.closest('[data-coursedel]');
    if (cdel) {
      var cdi2 = parseInt(cdel.getAttribute('data-coursedel'), 10);
      setCourses(courses().filter(function (x) { return x.i !== cdi2; }));
      route();
      return;
    }
    var rs = t.closest('[data-repsend]');
    if (rs) { sendReport(parseInt(rs.getAttribute('data-repsend'), 10)); return; }
  });

  window.addEventListener('hashchange', route);

  /* ---------- service worker ---------- */

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function () {});
    });
  }

  boot();
})();
