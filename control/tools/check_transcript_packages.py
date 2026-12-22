#!/usr/bin/env python3
"""Verify every transcript package manifest, shard and gap record (run by CI)."""
from collections import defaultdict
from pathlib import Path
import hashlib
import re
import subprocess
import sys

errors = []
seen_ids = set()

def fail(message):
    errors.append(message)
    print(f"::error::{message}")

def field(block, name, pattern=r"\S+"):
    match = re.search(rf"^    {re.escape(name)}:\s*({pattern})\s*$", block, flags=re.MULTILINE)
    return match.group(1) if match else None

def registered_canons():
    """(canon id, 'TX-<prefix>-') for every canon in control/branch_registry.yaml."""
    text = Path("control/branch_registry.yaml").read_text(encoding="utf-8")
    block = re.search(r"^branches:\s*\n(.*?)(?=^\S|\Z)", text, re.M | re.S)
    if not block:
        fail("registry has no branches block")
        return []
    starts = list(re.finditer(r"^  ([A-Z0-9_-]+):\s*$", block.group(1), re.M))
    out = []
    for i, m in enumerate(starts):
        part = block.group(1)[m.end():starts[i + 1].start() if i + 1 < len(starts) else len(block.group(1))]
        declared = re.search(r"^    prefix:\s*([A-Z0-9_]+)(?:\s+#.*)?\s*$", part, re.M)
        out.append((m.group(1), f"TX-{declared.group(1) if declared else m.group(1)}-"))
    return out

def check_scene_index(canon, canon_root, tid, total, index_text):
    """A package marked semantic_index: done has a scene file covering messages 1..total exactly
    (written by the server's save_scene_index); a pending one has none."""
    entry = re.search(rf"^\s+id:\s*{re.escape(tid)}\s*$(.*?)(?=^\s*-\s|\Z)", index_text, flags=re.MULTILINE | re.DOTALL)
    status = re.search(r"^\s+semantic_index:\s*(\S+)\s*$", entry.group(1), flags=re.MULTILINE) if entry else None
    path = canon_root / f"transcripts/scenes/{tid}.md"
    if not status or status.group(1) != "done":
        if path.is_file():
            fail(f"{path} exists but {tid} is not marked semantic_index: done")
        return
    if not path.is_file():
        fail(f"{tid} is marked semantic_index: done but {path} is missing")
        return
    text = path.read_text(encoding="utf-8")
    for marker in ("schema: storyweave-scene-index/v1", f"canon: {canon}", f"transcript_id: {tid}", f"messages: {total}"):
        if not re.search(rf"^{re.escape(marker)}$", text, flags=re.MULTILINE):
            fail(f"{path} header lacks '{marker}'")
    expected = 1
    for heading in re.findall(r"^## (.*)$", text, flags=re.MULTILINE):
        span = re.match(r"(\d{4,})-(\d{4,}) — \S", heading)
        if not span or int(span.group(1)) != expected or int(span.group(2)) < expected:
            fail(f"{path} scene '{heading}' does not continue from message {expected}")
            return
        expected = int(span.group(2)) + 1
    if expected != total + 1:
        fail(f"{path} scenes end at message {expected - 1}, but {tid} has {total}")

for canon, prefix in registered_canons():
    canon_root = Path("canons") / canon
    package_index = canon_root / "transcripts/packages.yaml"
    if not package_index.is_file():
        fail(f"missing transcript package index: {package_index}")
        continue

    index_text = package_index.read_text(encoding="utf-8")
    manifest_paths = re.findall(r"^\s+manifest:\s*(\S+)\s*$", index_text, flags=re.MULTILINE)
    if not manifest_paths and not re.search(r"^packages:\s*\[\]\s*$", index_text, flags=re.MULTILINE):
        fail(f"{package_index} contains no package manifests (use `packages: []` for a new canon)")

    for manifest_rel in manifest_paths:
        manifest = canon_root / manifest_rel
        if not manifest.is_file():
            fail(f"missing transcript package manifest: {manifest}")
            continue
        text = manifest.read_text(encoding="utf-8")

        tid_match = re.search(r"^transcript_id:\s*(\S+)\s*$", text, flags=re.MULTILINE)
        if not tid_match:
            fail(f"{manifest} has no transcript_id")
            continue
        tid = tid_match.group(1)
        if not tid.startswith(prefix):
            fail(f"{manifest} transcript_id {tid} does not match canon {canon}")
        if tid in seen_ids:
            fail(f"duplicate transcript_id: {tid}")
        seen_ids.add(tid)
        if manifest.parent.name != tid:
            fail(f"{manifest} directory name does not match transcript_id {tid}")

        canon_match = re.search(r"^canon:\s*(\S+)\s*$", text, flags=re.MULTILINE)
        if not canon_match or canon_match.group(1) != canon:
            fail(f"{manifest} canon field does not match {canon}")

        if "status: immutable" not in text or "canon_effect: evidence_only" not in text:
            fail(f"{manifest} is not marked immutable evidence-only")

        required_sharding = (
            "target_messages: 100",
            "hard_max_messages: 130",
            "preserve_user_assistant_exchange: true",
            "range_basis: retained-visible-message-ordinal",
        )
        for marker in required_sharding:
            if marker not in text:
                fail(f"{manifest} missing sharding marker: {marker}")

        hard_max_match = re.search(r"^\s+hard_max_messages:\s*(\d+)\s*$", text, flags=re.MULTILINE)
        hard_max = int(hard_max_match.group(1)) if hard_max_match else 130

        parts_section = text.split("\nparts:\n", 1)
        if len(parts_section) != 2:
            fail(f"{manifest} has no parts section")
            continue
        blocks = re.split(r"\n  - sequence:\s*", "\n" + parts_section[1])[1:]
        if not blocks:
            fail(f"{manifest} has no parts")
            continue

        sequences = []
        legacy_slices = defaultdict(list)
        expected_message_start = 1

        for block in blocks:
            seq_match = re.match(r"(\d{3})\s*\n", block)
            file_name = field(block, "file")
            legacy_name = field(block, "legacy_path")
            start_s = field(block, "legacy_byte_start", r"\d+")
            end_s = field(block, "legacy_byte_end", r"\d+")
            blob = field(block, "git_blob", r"[0-9a-f]{40}")
            bytes_s = field(block, "bytes", r"\d+")
            sha256 = field(block, "sha256", r"[0-9a-f]{64}")
            count_s = field(block, "message_count", r"\d+")
            messages_start_s = field(block, "messages_start", r"\d+")
            messages_end_s = field(block, "messages_end", r"\d+")

            if not all((seq_match, file_name, legacy_name, start_s, end_s, blob, bytes_s, sha256, count_s, messages_start_s, messages_end_s)):
                fail(f"malformed shard metadata in {manifest}")
                continue

            seq = seq_match.group(1)
            sequences.append(seq)
            package_payload = manifest.parent / file_name
            legacy_payload = Path(legacy_name)
            start = int(start_s)
            end = int(end_s)
            expected_bytes = int(bytes_s)
            message_count = int(count_s)
            messages_start = int(messages_start_s)
            messages_end = int(messages_end_s)

            if not package_payload.is_file():
                fail(f"missing package shard: {package_payload}")
                continue
            if not legacy_payload.is_file():
                fail(f"missing legacy compatibility payload: {legacy_payload}")
                continue

            package_bytes = package_payload.read_bytes()
            legacy_bytes = legacy_payload.read_bytes()

            if not (0 <= start < end <= len(legacy_bytes)):
                fail(f"invalid legacy byte slice for {package_payload}: {start}:{end} of {len(legacy_bytes)}")
                continue
            if package_bytes != legacy_bytes[start:end]:
                fail(f"package shard is not the declared exact legacy byte slice: {package_payload}")

            if len(package_bytes) != expected_bytes:
                fail(f"byte count mismatch for {package_payload}: expected {expected_bytes}, got {len(package_bytes)}")

            actual_sha256 = hashlib.sha256(package_bytes).hexdigest()
            if actual_sha256 != sha256:
                fail(f"SHA-256 mismatch for {package_payload}: expected {sha256}, got {actual_sha256}")

            actual_blob = subprocess.check_output(["git", "hash-object", str(package_payload)], text=True).strip()
            if actual_blob != blob:
                fail(f"Git blob mismatch for {package_payload}: expected {blob}, got {actual_blob}")

            if message_count < 1 or message_count > hard_max:
                fail(f"shard message count outside 1..{hard_max} for {package_payload}: {message_count}")
            if messages_start != expected_message_start:
                fail(f"non-contiguous package message range in {manifest}: expected start {expected_message_start:04d}, got {messages_start:04d}")
            if messages_end - messages_start + 1 != message_count:
                fail(f"message range/count mismatch for {package_payload}")
            expected_message_start = messages_end + 1

            legacy_slices[legacy_payload].append((start, end, package_bytes, package_payload))

        expected_sequences = [f"{i:03d}" for i in range(1, len(sequences) + 1)]
        if sequences != expected_sequences:
            fail(f"non-contiguous shard sequence in {manifest}: {sequences}")

        for legacy_payload, slices in legacy_slices.items():
            legacy_bytes = legacy_payload.read_bytes()
            slices.sort(key=lambda item: item[0])
            cursor = 0
            rebuilt = bytearray()
            for start, end, payload, package_payload in slices:
                if start != cursor:
                    fail(f"gap/overlap in shards for {legacy_payload}: expected byte {cursor}, got {start} at {package_payload}")
                rebuilt.extend(payload)
                cursor = end
            if cursor != len(legacy_bytes):
                fail(f"shards do not cover complete legacy source {legacy_payload}: end {cursor}, source {len(legacy_bytes)}")
            if bytes(rebuilt) != legacy_bytes:
                fail(f"shards do not reconstruct legacy source byte-for-byte: {legacy_payload}")

        check_scene_index(canon, canon_root, tid, expected_message_start - 1, index_text)

    for path in sorted((canon_root / "transcripts/scenes").glob("*.md")):
        if not re.search(rf"^\s+id:\s*{re.escape(path.stem)}\s*$", index_text, flags=re.MULTILINE):
            fail(f"{path} is a scene index for a package that is not registered")

    gap_pairs = re.findall(
        r"^\s+- id:\s*(GAP-[A-Z]+-[A-Z0-9-]+)\s*\n\s+path:\s*(\S+)\s*\n\s+status:\s*(\S+)\s*$",
        index_text,
        flags=re.MULTILINE,
    )
    for gap_id, gap_rel, gap_status in gap_pairs:
        gap_path = canon_root / gap_rel
        if not gap_path.is_file():
            fail(f"missing transcript gap record: {gap_path}")
            continue
        gap_text = gap_path.read_text(encoding="utf-8")
        if f"gap_id: {gap_id}" not in gap_text:
            fail(f"gap ID mismatch in {gap_path}")
        if f"status: {gap_status}" not in gap_text:
            fail(f"gap status mismatch in {gap_path}")

    active_id = re.search(r"^active_spool:\s*\n\s+id:\s*(\S+)\s*$", index_text, flags=re.MULTILINE)
    active_path = re.search(r"^active_spool:\s*\n\s+id:\s*\S+\s*\n\s+path:\s*(\S+)\s*$", index_text, flags=re.MULTILINE)
    # The active spool is optional: new canons capture through transcripts/live/ and have none.
    if re.search(r"^active_spool:", index_text, flags=re.MULTILINE):
        if not active_id or not active_id.group(1).startswith(prefix + "LIVE-"):
            fail(f"{package_index} has invalid active spool ID")
        if not active_path or not Path(active_path.group(1)).is_file():
            fail(f"{package_index} has missing active spool path")

if errors:
    print(f"Transcript package validation failed with {len(errors)} error(s).")
    sys.exit(1)
print(f"Transcript package validation passed for {len(seen_ids)} immutable package(s).")