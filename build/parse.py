#!/usr/bin/env python3
# Build the compact client-side dataset from the CC0 Egyptian drug database CSV.
import csv, json, re, collections, os

SRC = '/downloads/dwadata/egyptian-drug-database-main/data/egyptian-drugs.csv'
OUT = '/downloads/dawa/web/data/drugs.json'

FORMS = [
    (r'(?<![A-Z])F\.?\s?C\.?\s?TABS?\b|\bF\.?\s?C\.?\s?TAB\b|\bFCT\b', 'tablet'),
    (r'(?<![A-Z])TABS?\b|(?<![A-Z])TABLETS?\b|(?<![A-Z])TAB\b', 'tablet'),
    (r'\bCAPLETS?\b', 'caplet'),
    (r'(?<![A-Z])CAPS?\b|(?<![A-Z])CAPSULES?\b', 'capsule'),
    (r'\bODT\b', 'tablet'),
    (r'\bCHEW\.?\s?TABS?\b|\bCHEWABLES?\b|\bCHEW\b', 'tablet'),
    (r'\bEFF\.?\s?TABS?\b|\bEFFERVESCENT\b|\bEFF\b', 'eff'),
    (r'\bSYRUP\b|\bSYR\b|\bSUSP\.?\b|\bSUSPENSION\b|\bSUSP\b', 'liquid'),
    (r'(?<![A-Z])DROPS?\b|(?<![A-Z])DROP\b', 'drops'),
    (r'\bINJ\.?\b|\bINJECTION\b|\bAMP\.?\b|\bAMPOULES?\b|(?<![A-Z])VIALS?\b|\bSYRINGES?\b|\bINF\.?\b|\bINFUSION\b', 'injection'),
    (r'\bSUPP\.?\b|\bSUPPOSITORIES\b|\bSUPPOS\b', 'suppository'),
    (r'\bCREAM\b', 'cream'),
    (r'\bOINT\.?\b|\bOINTMENT\b', 'ointment'),
    (r'\bGEL\b', 'gel'),
    (r'\bSPRAY\b', 'spray'),
    (r'\bSACHETS?\b|\bSACH\.?\b|\bPACKETS?\b', 'sachet'),
    (r'\bSOLN\.?\b|\bSOLUTION\b', 'solution'),
    (r'\bLOTION\b', 'lotion'),
    (r'\bSHAMPOO\b', 'shampoo'),
    (r'\bSOAP\b', 'soap'),
    (r'\bPATCH(ES)?\b', 'patch'),
    (r'\bPOWDER\b|\bGRANULES\b', 'powder'),
    (r'\bMOUTHWASH\b|\bMOUTH\s*WASH\b|\bGARGLE\b', 'mouthwash'),
    (r'\bNEBUL', 'nebulizer'),
    (r'\bPESSAR', 'pessary'),
    (r'\bFOAM\b', 'foam'),
    (r'\bSERUM\b', 'serum'),
    (r'\bOIL\b', 'oil'),
    (r'\bPASTE\b', 'paste'),
    (r'\bEMULSION\b', 'emulsion'),
    (r'\bSUPP\b', 'suppository'),
]

FORM_AR = {
    'tablet': 'أقراص', 'caplet': 'أقراص', 'capsule': 'كبسولات', 'eff': 'أقراص فوارة',
    'liquid': 'شراب ومعلقات', 'drops': 'نقط', 'injection': 'حقن', 'suppository': 'لبوس',
    'cream': 'كريم', 'ointment': 'مرهم', 'gel': 'جل', 'spray': 'بخاخ', 'sachet': 'أكياس',
    'solution': 'محلول', 'lotion': 'لوشن', 'shampoo': 'شامبو', 'soap': 'صابون',
    'patch': 'لاصقة', 'powder': 'بودرة', 'mouthwash': 'غرغرة', 'nebulizer': 'بخاخ رذاذ',
    'pessary': 'لبوس مهبلي', 'foam': 'رغوة', 'serum': 'سيروم', 'oil': 'زيت',
    'paste': 'معجون', 'emulsion': 'مستحلب', 'other': 'أشكال أخرى',
}
COUNT_UNIT_AR = {
    'tablet': 'قرص', 'caplet': 'قرص', 'capsule': 'كبسولة', 'sachet': 'كيس',
    'suppository': 'لبوسة', 'patch': 'لاصقة', 'injection': 'أمبول', 'pessary': 'لبوسة',
}
PER_ML_FORMS = {'liquid', 'drops', 'solution', 'spray', 'nebulizer', 'mouthwash'}
PER_GRAM_FORMS = {'cream', 'ointment', 'gel', 'lotion', 'shampoo', 'soap', 'foam', 'serum', 'oil', 'paste', 'emulsion'}

NUM_UNIT = re.compile(r'(\d+(?:[.,]\d+)?)\s*(MG|GM|G|MCG|UG|IU|%|ML|CC)(\s*/\s*(?:ML|CC|GM|G))?', re.I)
PACK_X_RE = re.compile(r'(\d{1,4})\s*[X\u00d7]\s*\d+(?:\.\d+)?\s*(?:ML|CC|GM|G)\b', re.I)
PIECES_RE = re.compile(r'(\d{1,4})\s*(PIECES|PCS\.?|TABLETS?)\b', re.I)
COUNT_UNIT_RE = re.compile(
    r'(\d{1,4})\s*(?:[A-Z]\.?\s*){0,3}'
    r'(TABS?|TABLETS?|CAPS?|CAPSULES?|VIALS?|AMPS?|AMPOULES?|SACHETS?|SUPPOSITORIES|SUPP|PATCH(?:ES)?|SYRINGES?|PENS?|BOTTLES?|TUBES?|ODT|CAPLETS?)\b',
    re.I)
AR_JUNK = re.compile(r'[\u0600-\u06FF]')
UNIT_WORDS = {'MG', 'GM', 'G', 'MCG', 'UG', 'IU', 'ML', 'CC', '%'}


def find_form(name):
    best = None
    for order, (rx, key) in enumerate(FORMS):
        m = re.search(rx, name)
        if m:
            cand = (m.start(), order, key)
            if best is None or cand < best:
                best = cand
    return best


def clean_ar(s):
    s = (s or '').strip()
    s = re.sub(r'\s+', ' ', s)
    toks = s.split(' ')
    while toks:
        t = toks[-1]
        if not AR_JUNK.search(t):
            toks.pop()
            continue
        if len(t) <= 1:
            toks.pop()
            continue
        break
    out = ' '.join(toks).strip(' .-–/')
    out = re.sub(r'\s*/\s*$', '', out)
    return out


def title_en(s):
    words = []
    for w in s.split():
        if w.isdigit():
            words.append(w)
        elif len(w) <= 3 and w.isupper():
            words.append(w)
        else:
            words.append(w[:1].upper() + w[1:].lower())
    return ' '.join(words)


def split_name(name):
    toks = name.split()
    cut = len(toks)
    for i, t in enumerate(toks):
        t_up = t.upper()
        if re.fullmatch(r'\d+(?:[.,]\d+)?(?:%|MG|GM|G|MCG|UG|IU|ML|CC)(?:/(?:ML|CC))?', t_up) or re.fullmatch(r'\d+(?:[.,]\d+)?%', t_up):
            cut = i
            break
        if re.fullmatch(r'\d{1,4}(?:/\d{1,4})?', t) and i + 1 < len(toks):
            nxt = toks[i + 1].upper().strip('.,')
            if nxt in UNIT_WORDS or find_form(nxt) or re.match(r'^(MG|GM|G|MCG|UG|IU|ML|CC|%)', nxt):
                cut = i
                break
        if re.fullmatch(r'\d+(?:[.,]\d+)?/\d+(?:[.,]\d+)?', t):
            cut = i
            break
    brand = ' '.join(toks[:cut]) if cut > 0 else toks[0]
    spec = ' '.join(toks[cut:])
    brand = re.sub(r'[\s\-,/]+$', '', brand)
    if not brand:
        brand, spec = name, ''
    return title_en(brand), spec


def parse(name):
    form = 'other'
    formpos = None
    f = find_form(name)
    if f:
        formpos, _, form = f

    matches = []
    for m in NUM_UNIT.finditer(name):
        unit = m.group(2).upper().replace('GM', 'G').replace('UG', 'MCG')
        val = m.group(1).replace(',', '.')
        conc = (m.group(3) or '').upper().replace(' ', '')
        conc = '/' + re.sub(r'^/', '', conc) if conc else ''
        if unit == 'CC':
            unit = 'ML'
        matches.append({'v': val, 'u': unit, 'c': conc, 'start': m.start(), 'end': m.end()})

    # pack count
    pack = 0
    px = PACK_X_RE.search(name)
    cu = None
    for cu in COUNT_UNIT_RE.finditer(name):
        pass
    pxv = int(px.group(1)) if px else 0
    cuv = int(cu.group(1)) if cu else 0
    if cuv and 1 <= cuv <= 200 and (not pxv or cuv > pxv):
        pack = cuv
    elif pxv:
        pack = pxv
    elif formpos is not None:
        window = name[max(0, formpos - 26):formpos]
        for m in reversed(list(re.finditer(r'\b(\d{1,4})\b', window))):
            tail = window[m.end():m.end() + 4]
            if re.match(r'\s*(MG|GM|G|MCG|UG|ML|CC|%|IU|X)', tail, re.I):
                continue
            pack = int(m.group(1))
            break
    if not pack:
        pm = PIECES_RE.search(name)
        if pm:
            pack = int(pm.group(1))

    # size (volume/mass of the pack) vs strength
    size = None
    strength = []
    size_forms = PER_ML_FORMS | PER_GRAM_FORMS
    cand = [m for m in matches]
    if form in size_forms:
        for m in reversed(cand):
            if m['u'] == 'ML' and form in PER_ML_FORMS:
                size = float(m['v'])
                cand.remove(m)
                break
        if size is None:
            for m in reversed(cand):
                if m['u'] in ('G', 'ML') and form in PER_GRAM_FORMS:
                    size = float(m['v'])
                    cand.remove(m)
                    break
    for m in cand:
        if m['u'] == 'ML':
            continue
        strength.append(f"{m['v']} {m['u']}{m['c']}")
        if len(strength) == 2:
            break
    if form in COUNT_UNIT_AR and pack > 120:
        pack = 1
    if not pack and form in COUNT_UNIT_AR:
        pack = 1
    return form, strength, pack, size


def main():
    rows = list(csv.DictReader(open(SRC, encoding='utf-8')))
    dicts = {'sci': [], 'mfr': [], 'cls': [], 'route': []}
    idx = {k: {} for k in dicts}

    def di(k, v):
        v = (v or '').strip()
        if v not in idx[k]:
            idx[k][v] = len(dicts[k])
            dicts[k].append(v)
        return idx[k][v]

    out = []
    stats = collections.Counter()
    for r in rows:
        name_en = (r['commercial_name_en'] or '').strip()
        name_ar = clean_ar(r['commercial_name_ar'])
        sci = (r['scientific_name'] or '').strip()
        try:
            price = round(float(r['price_egp']), 2)
        except Exception:
            price = 0.0
        form, strength, pack, size = parse(name_en)
        brand, spec = split_name(name_en)
        unit_price = 0.0
        unit_kind = ''
        if form in COUNT_UNIT_AR and pack and 1 <= pack <= 1000 and price:
            unit_price = round(price / pack, 3)
            unit_kind = COUNT_UNIT_AR[form]
        elif form in (PER_ML_FORMS | PER_GRAM_FORMS) and size and size > 0 and price:
            unit_price = round(price / size, 3)
            unit_kind = 'مل' if form in PER_ML_FORMS else 'جم'
        if unit_price:
            stats['ppu'] += 1
        if form != 'other':
            stats['form'] += 1
        if strength:
            stats['strength'] += 1
        if pack:
            stats['pack'] += 1
        if size:
            stats['size'] += 1
        out.append([
            brand, spec, name_ar, di('sci', sci), di('mfr', r['manufacturer']),
            di('cls', r['drug_class']), di('route', r['route']), price,
            form, '/'.join(strength), pack, unit_price, unit_kind,
        ])

    for row in out:
        if row[11] and (row[11] < 0.05 or row[11] > row[7]):
            row[11] = 0.0
            row[12] = ''

    data = {
        'v': 1,
        'asOf': '2026-06',
        'count': len(out),
        'src': 'github.com/karem505/egyptian-drug-database (CC0-1.0)',
        'forms': FORM_AR,
        'dict': dicts,
        'rows': out,
    }
    with open(OUT, 'w', encoding='utf-8') as fh:
        json.dump(data, fh, ensure_ascii=False, separators=(',', ':'))
    print('wrote', OUT, round(os.path.getsize(OUT) / 1048576, 2), 'MB')
    print('stats', dict(stats), 'of', len(out))
    print('forms', collections.Counter(r[8] for r in out).most_common(10))


if __name__ == '__main__':
    main()
