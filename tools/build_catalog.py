#!/usr/bin/env python3
"""青空文庫の全作品カタログ data/catalog.json を生成する。

入力:
  - 青空文庫公式カタログ (list_person_all_extended_utf8.zip, UTF-8 BOM CSV)
  - GitHub aozorahack/aozorabunko_text の Trees API (本文ミラーの実在確認と
    txt バイト数。文字数の推定に使う)

ダウンロードした入力は tools/.cache/ にキャッシュする。キャッシュは
生成物ではないので、消しても再実行で取り直せる (--refresh で強制再取得)。

出力 data/catalog.json のスキーマはフロントエンドと共有の契約なので、
変更する場合は両方を直すこと。works の各要素は位置引数の配列:
  [id, title, titleReading, subtitle, orthoIdx, copyright, chars,
   authors, textPath, cardPerson, firstPublication, xhtmlPath]
  - authors: [[personId, roleIdx], ...] (著者→編者→校訂者→翻訳者→その他)
  - textPath: "000879/92_ruby_164" 形式。本文ミラーに実在する場合のみ。
    実 URL は cards/{person}/files/{basename}/{basename}.txt に対応する。
  - xhtmlPath: "001569/61517_78838.html" 形式。textPath が null で、公式
    XHTML URL が aozora.gr.jp の場合のみ入れる。それ以外は null。
  - chars: ミラーの txt バイト数からの推定値。ミラーにない作品は null。

works の並びは作品名のソート用読み順 (同点は作品ID順)。ソート用読み自体は
出力しないため、順序として残しておくと検索の初期表示がそのまま五十音順に
なる。フロントエンド側で並べ替える材料が他にない点もこの順序を選ぶ理由。
ただし読みがひらがなで始まらない作品 (欧文題など十数件) は末尾に回す。
Unicode 順のままだと記号・欧文題が先頭に来て初期表示が不自然なため。
先頭の空白・鉤括弧等は読み飛ばして判定する (「…」解説 のような作品は
五十音順の中に収まる)。

Python 標準ライブラリのみ。再実行可能 (同じ入力からは同じ出力になる。
ただし generatedAt は実行日)。
"""

import argparse
import csv
import io
import json
import re
import sys
import urllib.request
import zipfile
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

CATALOG_URL = "https://www.aozora.gr.jp/index_pages/list_person_all_extended_utf8.zip"
TREES_URL = (
    "https://api.github.com/repos/aozorahack/aozorabunko_text"
    "/git/trees/master?recursive=1"
)
TEXT_MIRROR = "https://github.com/aozorahack/aozorabunko_text"

ORTHO = ["新字新仮名", "新字旧仮名", "旧字旧仮名", "旧字新仮名", "その他"]
ROLES = ["著者", "翻訳者", "校訂者", "編者", "その他"]
# authors 配列内での表示順 (ROLES の添字順とは別)
ROLE_ORDER = ["著者", "編者", "校訂者", "翻訳者", "その他"]

# txt バイト数 -> 本文文字数の推定式 (42 作品サンプルで較正、中央値誤差約 5.8%)
CHARS_COEF = 0.4374
CHARS_OFFSET = 254
CHARS_MIN = 10

ROOT = Path(__file__).resolve().parent.parent
CACHE_DIR = Path(__file__).resolve().parent / ".cache"
OUTPUT_PATH = ROOT / "data" / "catalog.json"

TEXT_URL_RE = re.compile(
    r"https://www\.aozora\.gr\.jp/cards/(\d{6})/files/([^/]+)\.zip"
)
XHTML_URL_RE = re.compile(
    r"https://www\.aozora\.gr\.jp/cards/(\d{6})/files/([^/]+\.html?)"
)
CARD_URL_RE = re.compile(r"https://www\.aozora\.gr\.jp/cards/(\d{6})/card\d+\.html")
MIRROR_PATH_RE = re.compile(r"cards/(\d{6})/files/([^/]+)/\2\.txt")

REQUIRED_COLUMNS = [
    "作品ID", "作品名", "作品名読み", "ソート用読み", "副題", "初出",
    "文字遣い種別", "作品著作権フラグ", "図書カードURL",
    "人物ID", "姓", "名", "姓読み", "名読み", "役割フラグ",
    "テキストファイルURL", "XHTML/HTMLファイルURL",
]
# 作品単位で畳むときに全行で一致しているはずの列
WORK_COLUMNS = [
    "作品名", "作品名読み", "ソート用読み", "副題", "初出",
    "文字遣い種別", "作品著作権フラグ", "図書カードURL",
    "テキストファイルURL", "XHTML/HTMLファイルURL",
]


def download(url, dest, refresh):
    """dest にキャッシュがあれば使い、なければ (または refresh 時に) 取得する。"""
    if dest.exists() and not refresh:
        print(f"cache: {dest.relative_to(ROOT)}")
        return dest.read_bytes()
    print(f"download: {url}")
    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": "aozora-reader-catalog-builder",
            "Accept": "application/vnd.github+json, */*",
        },
    )
    with urllib.request.urlopen(request, timeout=120) as response:
        data = response.read()
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".tmp")
    tmp.write_bytes(data)
    tmp.replace(dest)
    return data


def parse_catalog_csv(zip_bytes):
    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as zf:
        names = zf.namelist()
        csv_name = next(
            (n for n in names if n.endswith("list_person_all_extended_utf8.csv")),
            next((n for n in names if n.endswith(".csv")), None),
        )
        assert csv_name, f"カタログ zip 内に CSV がない: {names}"
        text = zf.read(csv_name).decode("utf-8-sig")
    rows = list(csv.DictReader(io.StringIO(text)))
    assert rows, "カタログ CSV が空"
    missing = [c for c in REQUIRED_COLUMNS if c not in rows[0]]
    assert not missing, f"カタログ CSV に必要な列がない: {missing}"
    return rows


def parse_mirror(trees_bytes):
    """ミラー内の txt を {"{person}/{basename}": バイト数} にする。"""
    data = json.loads(trees_bytes.decode("utf-8"))
    assert data.get("truncated") is False, "Trees API の結果が truncated"
    mirror = {}
    for entry in data["tree"]:
        match = MIRROR_PATH_RE.fullmatch(entry["path"])
        if match:
            size = entry.get("size")
            assert type(size) is int, f"ミラーの txt にサイズがない: {entry['path']}"
            mirror[f"{match.group(1)}/{match.group(2)}"] = size
    assert mirror, "ミラーに txt が見つからない"
    return mirror


def estimate_chars(txt_bytes):
    return max(CHARS_MIN, round(CHARS_COEF * txt_bytes - CHARS_OFFSET))


def sort_key(sort_reading):
    """五十音順の並び替えキー。ひらがなで始まらない読みは末尾に回す。"""
    reading = sort_reading.lstrip(" 　「『▽")
    bucket = 0 if reading and "ぁ" <= reading[0] <= "ん" else 1
    return (bucket, reading)


def build(rows, mirror):
    people_raw = {}
    works_raw = {}  # 作品ID -> 行リスト (CSV 順を保持)
    for row in rows:
        person = (row["姓"], row["名"], row["姓読み"], row["名読み"])
        previous = people_raw.setdefault(row["人物ID"], person)
        assert previous == person, f"人物 {row['人物ID']} の氏名表記が揺れている"
        works_raw.setdefault(row["作品ID"], []).append(row)

    people = {}
    for person_id in sorted(people_raw):
        family, given, family_reading, given_reading = people_raw[person_id]
        # 名が空なら姓のみ。名読みだけ空の人物もいるため、空要素は詰める
        # (末尾に空白が残らないように)。
        name = family + given
        reading = " ".join(p for p in (family_reading, given_reading) if p)
        people[person_id] = [name, reading]

    works = []
    for work_id, work_rows in works_raw.items():
        first = work_rows[0]
        for column in WORK_COLUMNS:
            assert all(r[column] == first[column] for r in work_rows), (
                f"作品 {work_id} の {column} が行ごとに食い違う"
            )

        # authors: 同一人物・同一役割の重複を除き、役割順に並べる。
        # 同役割内は CSV 順 (安定ソートで保つ)。
        seen = set()
        authors = []
        for row in work_rows:
            role = row["役割フラグ"] if row["役割フラグ"] in ROLES else "その他"
            key = (row["人物ID"], role)
            if key in seen:
                continue
            seen.add(key)
            authors.append([row["人物ID"], ROLES.index(role)])
        authors.sort(key=lambda a: ROLE_ORDER.index(ROLES[a[1]]))

        # textPath はミラーに実在する場合のみ。公式テキスト URL が
        # aozora.gr.jp 以外 (外部ホスト) や空の作品、ミラー未収録の作品は null。
        text_path = None
        chars = None
        text_match = TEXT_URL_RE.fullmatch(first["テキストファイルURL"])
        if text_match:
            candidate = f"{text_match.group(1)}/{text_match.group(2)}"
            if candidate in mirror:
                text_path = candidate
                chars = estimate_chars(mirror[candidate])

        # xhtmlPath は本文 txt が読めない作品の代替としてのみ入れる。
        xhtml_path = None
        if text_path is None:
            xhtml_match = XHTML_URL_RE.fullmatch(first["XHTML/HTMLファイルURL"])
            if xhtml_match:
                xhtml_path = f"{xhtml_match.group(1)}/{xhtml_match.group(2)}"

        card_match = CARD_URL_RE.fullmatch(first["図書カードURL"])
        assert card_match, f"作品 {work_id} の図書カードURLが想定外: {first['図書カードURL']}"

        copyright_flag = first["作品著作権フラグ"]
        assert copyright_flag in ("あり", "なし"), (
            f"作品 {work_id} の著作権フラグが想定外: {copyright_flag!r}"
        )
        ortho = first["文字遣い種別"]
        ortho_idx = ORTHO.index(ortho) if ortho in ORTHO else ORTHO.index("その他")

        entry = [
            int(work_id),
            first["作品名"],
            first["作品名読み"],
            first["副題"],
            ortho_idx,
            1 if copyright_flag == "あり" else 0,
            chars,
            authors,
            text_path,
            card_match.group(1),
            first["初出"],
            xhtml_path,
        ]
        # ソート用読みは出力しないので、並び替え用に一時的に添える。
        # 空の作品 (欧文題など) は作品名読みで代用する。
        sort_reading = first["ソート用読み"] or first["作品名読み"]
        works.append((sort_key(sort_reading), entry[0], entry))

    works.sort(key=lambda item: (item[0], item[1]))

    return {
        "v": 1,
        "generatedAt": datetime.now(ZoneInfo("Asia/Tokyo")).date().isoformat(),
        "catalogSource": CATALOG_URL,
        "textMirror": TEXT_MIRROR,
        "ortho": ORTHO,
        "roles": ROLES,
        "people": people,
        "works": [entry for _, _, entry in works],
    }


def validate(catalog):
    """フロントエンドとの契約 (スキーマ) を検証する。違反があれば assert で落ちる。"""
    assert catalog["v"] == 1
    assert re.fullmatch(r"\d{4}-\d{2}-\d{2}", catalog["generatedAt"])
    assert catalog["ortho"] == ORTHO
    assert catalog["roles"] == ROLES

    people = catalog["people"]
    assert isinstance(people, dict) and people
    for person_id, value in people.items():
        assert re.fullmatch(r"\d{6}", person_id), person_id
        assert isinstance(value, list) and len(value) == 2
        assert all(isinstance(s, str) for s in value)
        assert value[0], f"人物 {person_id} の名前が空"

    seen_ids = set()
    for work in catalog["works"]:
        assert isinstance(work, list) and len(work) == 12, work
        (work_id, title, title_reading, subtitle, ortho_idx, copyright,
         chars, authors, text_path, card_person, first_publication,
         xhtml_path) = work
        assert type(work_id) is int and work_id not in seen_ids, work_id
        seen_ids.add(work_id)
        assert isinstance(title, str) and title
        assert isinstance(title_reading, str)
        assert isinstance(subtitle, str)
        assert type(ortho_idx) is int and 0 <= ortho_idx < len(ORTHO)
        assert copyright in (0, 1) and type(copyright) is int
        assert chars is None or (type(chars) is int and chars >= CHARS_MIN)
        assert isinstance(authors, list) and authors
        for person_id, role_idx in authors:
            assert person_id in people, f"作品 {work_id}: 未知の人物 {person_id}"
            assert type(role_idx) is int and 0 <= role_idx < len(ROLES)
        assert (text_path is None) == (chars is None), (
            f"作品 {work_id}: textPath と chars の有無が食い違う"
        )
        if text_path is not None:
            assert re.fullmatch(r"\d{6}/[^/]+", text_path), text_path
        assert re.fullmatch(r"\d{6}", card_person), card_person
        assert isinstance(first_publication, str)
        if xhtml_path is not None:
            assert text_path is None, f"作品 {work_id}: textPath と xhtmlPath が両方ある"
            assert re.fullmatch(r"\d{6}/[^/]+\.html?", xhtml_path), xhtml_path


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--refresh", action="store_true",
        help="キャッシュを使わず公式カタログと Trees API を再取得する",
    )
    args = parser.parse_args(argv)

    catalog_zip = download(
        CATALOG_URL, CACHE_DIR / "list_person_all_extended_utf8.zip", args.refresh
    )
    trees_json = download(TREES_URL, CACHE_DIR / "aozorabunko_text_trees.json", args.refresh)

    rows = parse_catalog_csv(catalog_zip)
    mirror = parse_mirror(trees_json)
    catalog = build(rows, mirror)
    validate(catalog)

    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(catalog, ensure_ascii=False, separators=(",", ":")) + "\n"
    tmp = OUTPUT_PATH.with_suffix(".json.tmp")
    tmp.write_text(payload, encoding="utf-8")
    tmp.replace(OUTPUT_PATH)

    works = catalog["works"]
    with_text = sum(1 for w in works if w[8] is not None)
    with_xhtml = sum(1 for w in works if w[11] is not None)
    print(f"rows: {len(rows)} / works: {len(works)} / people: {len(catalog['people'])}")
    print(f"copyright: {sum(w[5] for w in works)}")
    print(f"textPath: {with_text} / xhtmlPath only: {with_xhtml} / "
          f"neither: {len(works) - with_text - with_xhtml}")
    print(f"chars: {sum(1 for w in works if w[6] is not None)}")
    print(f"wrote: {OUTPUT_PATH.relative_to(ROOT)} "
          f"({OUTPUT_PATH.stat().st_size:,} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
