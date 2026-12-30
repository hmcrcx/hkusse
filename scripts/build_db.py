import argparse
import csv
import hashlib
import json
import os
import sqlite3
import sys
from datetime import datetime, timezone

DB_NAME = "PRN_Data.db"
AUTOCOMPLETE_NAME = "autocomplete_dict.json"
MANIFEST_NAME = "database-manifest.json"

# Keep the exact SQLite schema expected by USSE and the Cloudflare Worker API.
LR_COLUMNS = [
    "PRN", "SEQ_NUM", "BLOCK", "FLOOR", "FLAT",
    "HOUSE_NUM_PREFIX", "HOUSE_NUM_SUFFIX", "STREET_NAME_ENG", "STREET_NAME_CHN",
    "AREA_DESC_ENG", "AREA_DESC_CHN", "LOT_TYPE_CODE", "LOT_NAME", "LOT_NUM",
    "SECT1", "SUBSECT1", "SECT2", "SUBSECT2", "SECT3", "SUBSECT3", "SECT4",
    "EXTENSION", "MISC_ITEM", "FREE_FORMAT_ADDR_ENG", "FREE_FORMAT_ADDR_CHN",
    "DEV_NAME_ENG", "DEV_NAME_CHN", "FIRST_REFERENCE_LOT_PRN", "CLOSED"
]

FTS_COLUMNS_BY_SCOPE = {
    "all": [
        "FREE_FORMAT_ADDR_ENG",
        "FREE_FORMAT_ADDR_CHN",
        "DEV_NAME_ENG",
        "DEV_NAME_CHN",
        "STREET_NAME_ENG",
        "STREET_NAME_CHN",
    ],
    "addr": [
        "FREE_FORMAT_ADDR_ENG",
        "FREE_FORMAT_ADDR_CHN",
    ],
}

MAX_TURSO_IMPORT_BYTES = 2 * 1024 * 1024 * 1024  # 2 GiB cap for `turso db create --from-file`


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def parse_args():
    parser = argparse.ArgumentParser(
        description="Build a Turso-ready indexed SQLite database from HK PRN CSV files."
    )
    parser.add_argument(
        "--input-dir",
        default=".",
        help="Directory containing source CSV files (default: current directory).",
    )
    parser.add_argument(
        "--output-dir",
        default=".",
        help="Directory to write PRN_Data.db, autocomplete_dict.json, and manifest (default: current directory).",
    )
    parser.add_argument(
        "--fts-scope",
        choices=("all", "addr"),
        default="all",
        help="Columns to include in FTS5 trigram index: 'all' (default) or 'addr' (smaller DB).",
    )
    parser.add_argument(
        "--skip-fts",
        action="store_true",
        help="Skip building the FTS5 trigram virtual table.",
    )
    parser.add_argument(
        "--min-rows",
        type=int,
        default=0,
        help="Fail build if final row count is below this threshold.",
    )
    return parser.parse_args()


def get_unique(cur, column):
    cur.execute(
        f'SELECT DISTINCT "{column}" FROM addresses '
        f'WHERE "{column}" IS NOT NULL AND "{column}" != "" '
        f'ORDER BY "{column}"'
    )
    return [row[0] for row in cur.fetchall()]


def main():
    args = parse_args()
    input_dir = os.path.abspath(args.input_dir)
    output_dir = os.path.abspath(args.output_dir)
    os.makedirs(output_dir, exist_ok=True)

    db_path = os.path.join(output_dir, DB_NAME)
    autocomplete_path = os.path.join(output_dir, AUTOCOMPLETE_NAME)
    manifest_path = os.path.join(output_dir, MANIFEST_NAME)

    for suffix in ("", "-wal", "-shm"):
        stale = db_path + suffix
        if os.path.exists(stale):
            os.remove(stale)

    csv_files = sorted(
        f for f in os.listdir(input_dir)
        if f.lower().endswith(".csv") and os.path.isfile(os.path.join(input_dir, f))
    )
    if not csv_files:
        raise SystemExit(f"No CSV source files were found in {input_dir}.")

    print(f"Starting Turso-ready SQLite build (input: {input_dir}, output: {output_dir})...")
    conn = sqlite3.connect(db_path)
    cur = conn.cursor()

    # Fast bulk-load settings (converted to WAL + checkpointed cleanly at the end).
    cur.execute("PRAGMA synchronous = OFF;")
    cur.execute("PRAGMA journal_mode = MEMORY;")
    cur.execute("PRAGMA temp_store = MEMORY;")

    cur.execute(
        f"CREATE TABLE addresses ({', '.join(f'{col} TEXT' for col in LR_COLUMNS)}, "
        "PRIMARY KEY (PRN))"
    )
    conn.commit()

    placeholders = ", ".join(["?"] * len(LR_COLUMNS))
    source_counts = {}

    for filename in csv_files:
        filepath = os.path.join(input_dir, filename)
        print(f"Processing {filename}...")
        inserted_candidates = 0

        with open(filepath, "r", encoding="utf-8-sig", newline="") as f:
            reader = csv.DictReader(f)
            if not reader.fieldnames or "PRN" not in reader.fieldnames:
                print(f"  Skipped {filename}: missing PRN column.")
                continue

            rows = []
            for row in reader:
                prn = (row.get("PRN") or "").strip().upper()
                if not prn:
                    continue

                record = [prn if col == "PRN" else (row.get(col, "") or "") for col in LR_COLUMNS]
                rows.append(tuple(record))
                inserted_candidates += 1

                if len(rows) >= 10000:
                    cur.executemany(
                        f"INSERT OR IGNORE INTO addresses VALUES ({placeholders})",
                        rows,
                    )
                    rows.clear()

            if rows:
                cur.executemany(
                    f"INSERT OR IGNORE INTO addresses VALUES ({placeholders})",
                    rows,
                )

        conn.commit()
        source_counts[filename] = inserted_candidates
        print(f"  Source rows with PRN: {inserted_candidates:,}")

    cur.execute("SELECT COUNT(*) FROM addresses")
    row_count = cur.fetchone()[0]
    print(f"Total unique rows in addresses: {row_count:,}")

    if args.min_rows and row_count < args.min_rows:
        conn.close()
        raise SystemExit(
            f"Sanity check failed: built {row_count:,} rows, below --min-rows {args.min_rows:,}."
        )

    # Note: PRIMARY KEY (PRN) already creates an index for PRN; no duplicate idx_prn needed.
    print("Creating B-tree indexes for exact-match lookups...")
    indexes = [
        ("idx_ref_prn", "FIRST_REFERENCE_LOT_PRN"),
        ("idx_area_eng", "AREA_DESC_ENG COLLATE NOCASE"),
        ("idx_area_chn", "AREA_DESC_CHN"),
        ("idx_dev_eng", "DEV_NAME_ENG COLLATE NOCASE"),
        ("idx_dev_chn", "DEV_NAME_CHN"),
        ("idx_street_eng", "STREET_NAME_ENG COLLATE NOCASE"),
        ("idx_street_chn", "STREET_NAME_CHN"),
    ]
    for idx_name, expr in indexes:
        print(f"  Creating {idx_name} on ({expr})...")
        cur.execute(f"CREATE INDEX IF NOT EXISTS {idx_name} ON addresses({expr})")
    conn.commit()

    print("Extracting autocomplete dictionary...")
    pim_dict = {
        "distEng": get_unique(cur, "AREA_DESC_ENG"),
        "distChi": get_unique(cur, "AREA_DESC_CHN"),
        "devEng": get_unique(cur, "DEV_NAME_ENG"),
        "devChi": get_unique(cur, "DEV_NAME_CHN"),
        "streetEng": get_unique(cur, "STREET_NAME_ENG"),
        "streetChi": get_unique(cur, "STREET_NAME_CHN"),
    }

    with open(autocomplete_path, "w", encoding="utf-8", newline="\n") as f:
        json.dump(pim_dict, f, ensure_ascii=False, separators=(",", ":"))
        f.write("\n")

    # Run VACUUM *before* populating the external-content FTS5 table so hidden
    # rowids in `addresses` cannot shift out of sync with `addresses_fts`.
    print("Vacuuming base table before FTS5 build...")
    cur.execute("VACUUM")
    conn.commit()

    fts_columns = []
    if not args.skip_fts:
        fts_columns = FTS_COLUMNS_BY_SCOPE[args.fts_scope]
        print(f"Creating external-content FTS5 trigram index ({', '.join(fts_columns)})...")
        col_defs = ", ".join(fts_columns)
        try:
            cur.execute(
                f"CREATE VIRTUAL TABLE addresses_fts USING fts5("
                f"{col_defs}, "
                f"content='addresses', "
                f"content_rowid='rowid', "
                f"tokenize='trigram'"
                f")"
            )
            cur.execute("INSERT INTO addresses_fts(addresses_fts) VALUES('rebuild')")
            conn.commit()
        except sqlite3.OperationalError as exc:
            conn.close()
            raise SystemExit(
                f"Failed to create FTS5 trigram index ({exc}). "
                "Verify Python's SQLite build includes FTS5 trigram support (SQLite 3.34+)."
            ) from exc

    print("Running ANALYZE...")
    cur.execute("ANALYZE")
    conn.commit()

    print("Enabling WAL mode and checkpointing for Turso import...")
    cur.execute("PRAGMA journal_mode = WAL;")
    mode_row = cur.fetchone()
    journal_mode = mode_row[0] if mode_row else ""
    cur.execute("PRAGMA wal_checkpoint(TRUNCATE);")
    conn.commit()
    cur.close()
    conn.close()

    # Remove empty WAL/SHM sidecars if left behind after TRUNCATE checkpoint.
    for suffix in ("-wal", "-shm"):
        sidecar = db_path + suffix
        if os.path.exists(sidecar) and os.path.getsize(sidecar) == 0:
            try:
                os.remove(sidecar)
            except OSError:
                pass

    raw_bytes = os.path.getsize(db_path)
    autocomplete_bytes = os.path.getsize(autocomplete_path)
    db_sha256 = sha256_file(db_path)
    autocomplete_sha256 = sha256_file(autocomplete_path)

    if raw_bytes >= MAX_TURSO_IMPORT_BYTES:
        print(
            f"WARNING: {DB_NAME} is {raw_bytes / 1024 / 1024:.1f} MiB, which exceeds "
            "Turso's 2 GiB --from-file limit. Re-run with --fts-scope addr or --skip-fts.",
            file=sys.stderr,
        )

    manifest = {
        "schemaVersion": 3,
        "builtAtUtc": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "rowCount": row_count,
        "columns": LR_COLUMNS,
        "ftsEnabled": not args.skip_fts,
        "ftsScope": "none" if args.skip_fts else args.fts_scope,
        "ftsColumns": fts_columns,
        "journalMode": journal_mode,
        "database": {
            "file": DB_NAME,
            "sha256": db_sha256,
            "rawBytes": raw_bytes,
        },
        "autocomplete": {
            "file": AUTOCOMPLETE_NAME,
            "sha256": autocomplete_sha256,
            "bytes": autocomplete_bytes,
        },
        "sources": source_counts,
    }

    with open(manifest_path, "w", encoding="utf-8", newline="\n") as f:
        json.dump(manifest, f, ensure_ascii=False, separators=(",", ":"))
        f.write("\n")

    print("\nBuild Complete!")
    print(f"-> Created: {DB_NAME} ({raw_bytes / 1024 / 1024:.1f} MiB, journal_mode={journal_mode})")
    print(f"-> Created: {AUTOCOMPLETE_NAME} ({autocomplete_bytes / 1024:.1f} KiB)")
    print(f"-> Created: {MANIFEST_NAME}")
    print(f"-> DB SHA-256: {db_sha256}")
    print(f"-> Autocomplete SHA-256: {autocomplete_sha256}")


if __name__ == "__main__":
    main()
