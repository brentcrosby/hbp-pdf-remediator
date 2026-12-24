"""Independent regression checks for the two HBP layouts, run entirely locally.

Usage: python test/validate.py original.pdf export.pdf full [--expect-ua yes|no|auto]
       [--pdfium] [--vera /path/to/verapdf]
Exit 1 indicates a failed project invariant. Auto accepts a valid PDF/UA-1
identifier or no identifier. Strip always forbids one. With --expect-ua yes
and --vera, the PDF/UA-1 machine profile must also pass. Human review remains
necessary independently of the metadata and machine checks.
No PDF content or file names are written to the JSON report.

This is a regression suite for the supplied HBP samples at default settings.
It expects standard 4/5-row summaries, 3 leading phase-history columns, and
currency text shown as single runs. Other layouts require manual verification.
"""
import argparse
import json
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
from graphlib import CycleError, TopologicalSorter
from xml.dom import minidom
from xml.parsers.expat import ExpatError

import pymupdf
from pypdf import PdfReader
from pypdf.generic import ByteStringObject, IndirectObject, NullObject, TextStringObject


TEXT = {b"Tj", b"TJ", b"'", b'"'}
PAINT = TEXT | {b"Do", b"sh", b"INLINE IMAGE", b"S", b"s", b"f", b"F", b"f*",
                b"B", b"B*", b"b", b"b*"}
MARKUP = {b"BMC", b"BDC", b"EMC", b"MP", b"DP"}
# Monetary text runs found in the two input templates. All other operators,
# including split text runs and numbers smaller than 1,000, are also compared.
MONEY = re.compile(r"(?:[+\-−]?\d{1,3}(?:,\d{3})+(?:\.\d+)?|0)")
YEAR = re.compile(r"(?:\d{2}|\d{4})/\d{2}")


def get(x):
    return x.get_object() if isinstance(x, IndirectObject) else x


def ref(x):
    r = x if isinstance(x, IndirectObject) else getattr(x, "indirect_reference", None)
    return (r.idnum, r.generation) if r is not None else None


def items(x):
    obj = get(x)
    if obj is None or isinstance(obj, NullObject):
        return []
    return obj if isinstance(obj, list) else [x]


def flag(x):
    return getattr(get(x), "value", False) is True


def text_run(args, op):
    if op not in TEXT:
        return ""
    values = args[-1] if op == b"TJ" else [args[-1]]
    return "".join(x.decode("latin1") if isinstance(x, bytes) else str(x)
                   for x in values if isinstance(x, (str, bytes))).strip()


def program(page):
    # A TJ array may be split between list labels and their bodies. Expand
    # each array into its individual string and distance operands, in order.
    result = []
    for args, op in page.get_contents().operations:
        if op == b"TJ":
            result.extend((op, item) for item in args[0])
        elif op not in MARKUP:
            result.append((op, args))
    return result


def links(page):
    """Compare actual link actions as well as viewer-resolved destinations."""
    result = []
    for a in items(page.get("/Annots")):
        obj = get(a)
        action = get(obj.get("/A", {}))
        result.append((obj.get("/Subtype"), list(obj["/Rect"]), action.get("/S"),
                       str(action.get("/URI", ""))))
    return result


def resolved(page):
    return [{k: v for k, v in link.items() if k not in {"xref", "id"}}
            for link in page.get_links()]


def compare(original, output, dpi, check, counts):
    src, dst = PdfReader(original), PdfReader(output, strict=True)
    with pymupdf.open(original) as a, pymupdf.open(output) as b:
        check(not b.is_repaired, "MuPDF needed to repair the output while opening")
        check(len(a) == len(b) == len(src.pages) == len(dst.pages), "Page count changed")
        counts["pages"] = len(b)
        for i, (p, q) in enumerate(zip(src.pages, dst.pages)):
            at = f"Page {i+1}"
            check((p.mediabox, p.cropbox, p.rotation) == (q.mediabox, q.cropbox, q.rotation),
                  f"{at}: page geometry changed")
            check(program(p) == program(q), f"{at}: non-markup PDF operators changed")
            check(links(p) == links(q) and resolved(a[i]) == resolved(b[i]),
                  f"{at}: annotation or link destination changed")
            check(a[i].get_text() == b[i].get_text(), f"{at}: extracted text differs")
            check([f[1:] for f in a[i].get_fonts()] == [f[1:] for f in b[i].get_fonts()],
                  f"{at}: font resources differ")
            left, right = a[i].get_pixmap(dpi=dpi), b[i].get_pixmap(dpi=dpi)
            same = (left.width == right.width and left.height == right.height
                    and left.samples == right.samples)
            check(same, f"{at}: different rendered pixels at {dpi} dpi")
            counts["identicalRenders"] += int(same)
    return dst


def pdfium_compare(original, output, dpi, check, counts):
    """Render independently of MuPDF with the engine used by Chromium."""
    import pypdfium2 as pdfium
    with pdfium.PdfDocument(original) as src, pdfium.PdfDocument(output) as dst:
        check(len(src) == len(dst), "PDFium page count mismatch")
        for i in range(min(len(src), len(dst))):
            a = src[i].render(scale=dpi / 72)
            b = dst[i].render(scale=dpi / 72)
            same = a.width == b.width and a.height == b.height and bytes(a.buffer) == bytes(b.buffer)
            check(same, f"Page {i+1}: PDFium rendering differs at {dpi} dpi")
            counts["identicalPdfiumRenders"] += int(same)
            a.close()
            b.close()


def positions(page):
    # Use pypdf's independent text/graphics matrices, not the app's recognizer.
    coords = []

    def visit(op, args, cm, tm):
        if op in TEXT:
            x, y = tm[4:]
            coords.append((cm[0]*x + cm[2]*y + cm[4], cm[1]*x + cm[3]*y + cm[5]))

    page.extract_text(visitor_operand_before=visit)
    return iter(coords)


def scan(page, number, strip, check, counts):
    """Return marked text indexed by the MCID in the actual output stream."""
    stack, ids, content = [], set(), defaultdict(list)
    props = get(page["/Resources"].get("/Properties", {}))
    coords = positions(page)
    for args, op in page.get_contents().operations:
        if op in {b"BMC", b"BDC"}:
            attrs = args[1] if op == b"BDC" else {}
            if isinstance(attrs, str):
                attrs = get(props.get(attrs, {}))
            mid = get(attrs).get("/MCID")
            artifact = args[0] == "/Artifact"
            if mid is not None:
                check(not strip, f"Page {number}: obsolete MCID")
                check(isinstance(mid, int) and mid >= 0 and mid not in ids,
                      f"Page {number}: invalid or repeated MCID {mid}")
                ids.add(mid)
                counts["mcids"] += 1
            if artifact:
                counts["artifacts"] += 1
            stack.append((mid, artifact))
        elif op == b"EMC":
            check(bool(stack), f"Page {number}: unmatched EMC")
            if stack:
                stack.pop()
        elif op in PAINT:
            counts["paintOperators"] += 1
            mids = [mid for mid, _ in stack if mid is not None]
            art = any(a for _, a in stack)
            if not strip:
                check(len(mids)+int(art) == 1,
                      f"Page {number}: paint without a single MCID or artifact owner")
            if op in TEXT:
                s = text_run(args, op)
                x, y = next(coords)
                counts["textOperators"] += 1
                if number > 1 and (s.endswith("Summary:") or s == "Phase Funding Details:"):
                    counts["tableTitles"] += 1
                if MONEY.fullmatch(s):
                    counts["amountRuns"] += 1
                    counts["negativeAmountRuns"] += int(s[0] in "-−")
                    if not strip:
                        check(bool(mids) and not art, f"Page {number}: amount marked as artifact")
                if mids:
                    content[mids[-1]].append((number, s, x, y))
    check(not stack, f"Page {number}: unclosed marked content")
    return {mid: content[mid] for mid in ids}


def tree_entries(tree, key, check):
    """Flatten a PDF name/number tree, rejecting cycles and duplicate keys."""
    result, seen = {}, set()

    def visit(x):
        if ref(x) is not None:
            if ref(x) in seen:
                check(False, f"Cycle in {key} tree")
                return
            seen.add(ref(x))
        node = get(x)
        pairs = get(node.get(key, []))
        check(len(pairs) % 2 == 0, f"Odd pair count in {key} tree")
        for k, v in zip(pairs[::2], pairs[1::2]):
            check(k not in result, f"Duplicate key in {key} tree")
            result[k] = v
        for child in items(node.get("/Kids")):
            visit(child)

    visit(tree)
    return result


def attributes(obj, classes):
    result = {}
    for attr in items(obj.get("/C")) + items(obj.get("/A")):
        value = get(attr)
        if isinstance(value, str):
            value = classes.get(value)
        for raw in items(value):
            entry = get(raw)
            if isinstance(entry, dict) and entry.get("/O") == "/Table":
                result.update(entry)
    return result


def header_graph(cells, role, attrs, ids, label, check, counts):
    """Resolve explicit TH and TD associations once per physical cell, including spans."""
    local = {ref(cell) for cell in cells.values() if role(cell) == "/TH"}
    edges = defaultdict(set)
    for (r, c), cell in cells.items():
        source = ref(cell)
        a = attrs(get(cell))
        if "/Headers" not in a:
            continue
        at = f"{label}: cell {r+1},{c+1}"
        links = get(a["/Headers"])
        if not isinstance(links, list) or not links:
            check(False, f"{at} has an invalid Headers array")
            continue
        for h in links:
            key = get(h)
            if not isinstance(key, (TextStringObject, ByteStringObject)) or not key:
                check(False, f"{at} has an invalid header ID")
                continue
            target = ref(ids.get(key))
            if not target or target not in local:
                check(False, f"{at} references a missing, non-header or different-table ID")
            elif target == source:
                check(False, f"{at} references itself")
            elif target in edges[source]:
                check(False, f"{at} has a duplicate header reference")
            else:
                edges[source].add(target)
                counts["explicitHeaderLinks"] += 1
                counts["headerLinksFromTH" if source in local else "headerLinksFromTD"] += 1
    try:
        TopologicalSorter(edges).prepare()
    except CycleError:
        check(False, f"{label}: cycle among header references")
    return edges


def history_headers(grid, nrows, cols, edges, role, label, check, counts):
    """Match the Line Item template's record boundaries without trusting generated ID names."""
    def expect(r, c, required):
        actual = edges.get(ref(grid[r, c]), set())
        check(actual == required, f"{label}: incorrect history associations at {r+1},{c+1}")

    group, sources = set(), set()
    for r in range(1, nrows):
        if role(grid[r, 0]) == "/TH":
            # Source rows share the same project and phase through RowSpan.
            current = {ref(grid[r, 0]), ref(grid[r, 2])}
            check(not group or current == group, f"{label}: inconsistent spans at row {r+1}")
            group = current
            source = ref(grid[r, 1])
            sources.add(source)
            for c in (0, 2):
                expect(r, c, {ref(grid[0, c])})
            expect(r, 1, group | {ref(grid[0, 1])})
            for c in range(3, cols):
                expect(r, c, group | {source, ref(grid[0, c])})
        else:
            # The spanning notes must belong to every funding source in this record.
            check(bool(group and sources), f"{label}: history notes without funding rows at {r+1}")
            check(all(ref(grid[r, c]) == ref(grid[r, 0]) for c in range(cols-2)),
                  f"{label}: incomplete history note span at row {r+1}")
            expect(r, 0, group | sources)
            expect(r, cols-2, group)
            expect(r, cols-1, group | {ref(grid[r, cols-2]), ref(grid[0, cols-1])})
            counts["phaseHistoryRecords"] += 1
            group, sources = set(), set()
    check(not group, f"{label}: history ends without a note and total row")


def table_check(node, runs, role, attrs, ids, number, check, counts):
    """Expand spans and check fiscal columns independently of the app."""
    label = f"Table {number}"
    check(bool(str(get(attrs(node).get("/Summary", ""))).strip()), f"{label}: missing Summary")
    rows = []
    for child in items(node.get("/K")):
        if role(child) in {"/THead", "/TBody", "/TFoot"}:
            rows.extend(items(get(child).get("/K")))
        elif role(child) == "/TR":
            rows.append(child)
        elif role(child) != "/Caption":
            check(False, f"{label}: unexpected direct child")
    check(len(rows) >= 2, f"{label}: incomplete table")
    grid, cells = {}, {}
    for r, row in enumerate(rows):
        c = 0
        check(role(row) == "/TR", f"{label}: invalid row role")
        for cell in items(get(row).get("/K")):
            while (r, c) in grid:
                c += 1
            a, tag = attrs(get(cell)), role(cell)
            cells[r, c] = cell
            check(tag in {"/TH", "/TD"}, f"{label}: invalid cell role")
            if tag == "/TH":
                scopes = {"/Column", "/Both"} if r == 0 else {"/Row", "/Both"}
                check(a.get("/Scope") in scopes, f"{label}: header scope at {r+1},{c+1}")
            else:
                check(r > 0, f"{label}: first row contains a TD")
                if not runs[ref(cell)]:
                    counts["emptyTD"] += 1
            height, width = get(a.get("/RowSpan", 1)), get(a.get("/ColSpan", 1))
            if not (isinstance(height, int) and isinstance(width, int)
                    and 1 <= height <= len(rows)-r and 1 <= width <= 100):
                check(False, f"{label}: invalid span")
                return
            for y in range(r, r+height):
                for x in range(c, c+width):
                    check((y, x) not in grid, f"{label}: overlapping spans")
                    grid[y, x] = cell
            c += width
    cols = max((c for _, c in grid), default=-1)+1
    check(len(grid) == len(rows)*cols and cols > 1, f"{label}: irregular rows")
    edges = header_graph(cells, role, attrs, ids, label, check, counts)
    headers = {}
    for c in range(cols):
        values = runs[ref(grid.get((0, c)))]
        for page, s, x, y in values:
            if s in {"Prior", "Beyond", "Total"} or YEAR.fullmatch(s):
                headers[c] = x
                break
    check(len(headers) >= 4, f"{label}: fiscal header row not recognized")
    if not headers:
        return
    check(list(headers.values()) == sorted(headers.values()),
          f"{label}: fiscal headers out of visual order")
    check(set(headers) == set(range(min(headers), cols)), f"{label}: missing fiscal column")
    history = min(headers) == 3
    check(min(headers) in {1, 3}, f"{label}: unexpected row header width")
    if history and len(grid) == len(rows)*cols:
        history_headers(grid, len(rows), cols, edges, role, label, check, counts)
    elif not history:
        title = "".join(s for _, s, _, _ in runs[ref(grid.get((0, 0)))])
        expected = 5 if re.sub(r"\s", "", title.lower()).startswith("phasesummary") else 6
        check(len(rows) == expected, f"{label}: incomplete summary rows")
    for (r, c), cell in grid.items():
        if not r or role(cell) != "/TD" or get(attrs(get(cell)).get("/ColSpan", 1)) != 1:
            continue
        values = runs[ref(cell)]
        amounts = [v for v in values if MONEY.fullmatch(v[1])]
        check(len(amounts) <= 1, f"{label}: multiple amounts at {r+1},{c+1}")
        check(c in headers, f"{label}: unscoped data at {r+1},{c+1}")
        if not values:
            check(not get(cell).get("/ActualText"), f"{label}: replacement text on blank cell")
        row_headers = [grid[r, j] for j in range(c) if (r, j) in grid and role(grid[r, j]) == "/TH"]
        check(bool(row_headers), f"{label}: no row header at {r+1},{c+1}")
        for page, s, x, y in amounts:
            # An approximate midpoint is sufficient for these 60+ pt columns.
            # The tolerance leaves near-boundary cases to manual review.
            center = x + len(s)*2
            closest = min(headers, key=lambda col: abs(headers[col]+8-center))
            if c not in headers or abs(headers[c]+8-center) > abs(headers[closest]+8-center)+4:
                check(False, f"{label}: page {page} row {r+1} amount in column {c+1}, expected {closest+1}")
            anchors = [v for h in row_headers for v in runs[ref(h)] if v[0] == page]
            check(any(abs(y-v[3]) < 11 for v in anchors),
                  f"{label}: page {page} row {r+1} amount not aligned with its label")
            counts["amountsInCells"] += 1


UA_NS = "http://www.aiim.org/pdfua/ns/id/"
RDF_NS = "http://www.w3.org/1999/02/22-rdf-syntax-ns#"


def ua_identification(catalog, strip, expected, check, counts):
    """Check both XML spellings of a simple XMP property. Keep the actual
    prefix as well as the resolved URI, since PDF/UA-1 requires both.
    An unused xmlns declaration after removing an identifier is harmless.
    """
    result = {"expected": expected, "present": None, "part": None, "valid": None}
    counts["uaPartEntries"] = 0
    errors = set()
    if "/Metadata" in catalog:
        meta = catalog["/Metadata"]
        if (not hasattr(meta, "get_data") or meta.get("/Type") != "/Metadata"
                or meta.get("/Subtype") != "/XML"):
            check(False, "Invalid catalog Metadata stream")
            result["valid"] = False
            return result
        try:
            xml = meta.get_data().decode("utf-8-sig")
            if "<!DOCTYPE" in xml or "<!ENTITY" in xml or "\x00" in xml:
                raise ValueError("Unsupported XMP encoding or declaration")
            dom = minidom.parseString(xml)
        except (ValueError, ExpatError, RecursionError):
            check(False, "Invalid or unsupported XMP packet")
            result["valid"] = False
            return result
        with dom:
            rdf = dom.getElementsByTagNameNS(RDF_NS, "RDF")
            for elem in dom.getElementsByTagName("*"):
                for prop in [elem, *elem.attributes.values()]:
                    prefix = prop.prefix or ""
                    uri = prop.namespaceURI or ""
                    if prefix.lower() != "pdfuaid" and "/pdfua/ns/id" not in uri.lower():
                        continue
                    if prefix != "pdfuaid" or uri != UA_NS:
                        errors.add("Invalid PDF/UA namespace or prefix")
                    if prop.localName != "part":
                        errors.add("Unexpected PDF/UA metadata property for PDF/UA-1")
                        continue
                    counts["uaPartEntries"] += 1
                    if prop is elem:
                        owner = elem.parentNode
                        if (any(a.namespaceURI != minidom.XMLNS_NAMESPACE for a in elem.attributes.values())
                                or any(n.nodeType == n.ELEMENT_NODE for n in elem.childNodes)):
                            errors.add("PDF/UA part must be a simple integer")
                        value = "".join(n.data for n in elem.childNodes
                                        if n.nodeType in {n.TEXT_NODE, n.CDATA_SECTION_NODE})
                    else:
                        owner, value = elem, prop.value
                    if value.strip() != "1":
                        errors.add("Expected PDF/UA part 1")
                    if (len(rdf) != 1 or owner.parentNode is not rdf[0]
                            or owner.namespaceURI != RDF_NS or owner.localName != "Description"
                            or owner.getAttributeNS(RDF_NS, "about")):
                        errors.add("PDF/UA part outside the document RDF Description")
    n = counts["uaPartEntries"]
    if n > 1:
        errors.add("Duplicate PDF/UA part declarations")
    result["present"] = bool(n)
    if n or errors:
        result["valid"] = not errors
    if n == 1 and not errors:
        result["part"] = 1
    for error in sorted(errors):
        check(False, error)
    if strip or expected == "no":
        check(not n, "Unexpected PDF/UA identification")
    if expected == "yes":
        check(result["part"] == 1, "Required PDF/UA-1 identification absent or invalid")
    return result


def structural(doc, strip, check, counts):
    catalog = doc.root_object
    mark = flag(get(catalog.get("/MarkInfo", {})).get("/Marked"))
    check(mark != strip, "MarkInfo/Marked disagrees with mode")
    check(("/StructTreeRoot" in catalog) != strip, "Unexpected structure tree state")
    if strip:
        # Check all written indirect dictionaries, including those in object
        # streams, so merely unlinking StructTreeRoot cannot pass the test.
        refs = {(n, g) for g, entries in doc.xref.items() for n in entries if n}
        refs.update((n, 0) for n in doc.xref_objStm)
        for n, generation in refs:
            obj = doc.get_object(IndirectObject(n, generation, doc))
            if not isinstance(obj, dict):
                continue
            check(obj.get("/Type") not in {"/StructElem", "/StructTreeRoot", "/MCR", "/OBJR"},
                  "Obsolete structure object in baseline")
            check(not {"/MCID", "/StructParent", "/StructParents", "/ParentTree", "/SE"}.intersection(obj),
                  "Obsolete structural association in baseline")
    page_tokens, links_by_ref, keys = {}, {}, set()
    pgrefs = {ref(p): n for n, p in enumerate(doc.pages, start=1)}
    for n, p in enumerate(doc.pages, start=1):
        page_tokens[n] = scan(p, n, strip, check, counts)
        for annot in items(p.get("/Annots")):
            if strip:
                check("/StructParent" not in get(annot), f"Page {n}: leftover annotation parent")
            if get(annot).get("/Subtype") == "/Link":
                links_by_ref[ref(annot)] = (n, get(annot))
                counts["links"] += 1
        if strip:
            check("/StructParents" not in p, f"Page {n}: leftover StructParents")
        else:
            check(p.get("/Tabs") == "/S", f"Page {n}: tab order not structural")
    if strip or "/StructTreeRoot" not in catalog:
        return
    check(bool(catalog.get("/Lang")), "Missing document language")
    check(bool(doc.metadata and doc.metadata.title), "Missing document title")
    check(flag(get(catalog.get("/ViewerPreferences", {})).get("/DisplayDocTitle")),
          "Viewer preferences do not display the document title")
    if len(doc.pages) > 20:
        check(bool(doc.outline), "Long report has no bookmarks")
    tree = catalog["/StructTreeRoot"]
    check(tree.get("/Type") == "/StructTreeRoot", "Invalid StructTreeRoot dictionary")
    parents = tree_entries(tree.get("/ParentTree", {}), "/Nums", check)
    ids = tree_entries(tree.get("/IDTree", {}), "/Names", check)
    roles, classes = get(tree.get("/RoleMap", {})), get(tree.get("/ClassMap", {}))
    visited, mapped_ids, headings, tables = set(), {}, [], []
    owners, objects, runs = {}, {}, defaultdict(list)

    def role(x):
        obj = get(x)
        r = obj.get("/S") if isinstance(obj, dict) else None
        chain = set()
        while r in roles:
            if r in chain:
                check(False, "RoleMap cycle")
                break
            chain.add(r)
            r = get(roles[r])
        return r

    def attrs(obj):
        return attributes(obj, classes)

    def walk(x, parent, page):
        obj, here, ancestor = get(x), ref(x), ref(parent)
        if isinstance(obj, int) or (isinstance(obj, dict) and obj.get("/Type") == "/MCR"):
            if isinstance(obj, int):
                mid = obj
            else:
                mid = obj["/MCID"]
                page = pgrefs.get(ref(obj.get("/Pg")), page)
            check((page, mid) not in owners, f"Page {page}: repeated structure MCID {mid}")
            check(mid in page_tokens.get(page, {}), f"Page {page}: missing MCID {mid}")
            owners[page, mid] = ancestor
            return page_tokens.get(page, {}).get(mid, [])
        if isinstance(obj, dict) and obj.get("/Type") == "/OBJR":
            key = ref(obj.get("/Obj"))
            check(key in links_by_ref and key not in objects, "Dangling or repeated OBJR")
            check(role(parent) == "/Link", "Link OBJR has wrong owner")
            if key in links_by_ref:
                check(pgrefs.get(ref(obj.get("/Pg")), page) == links_by_ref[key][0],
                      "OBJR points to wrong page")
            objects[key] = ancestor
            return []
        if not isinstance(obj, dict) or not here or here in visited:
            check(False, "Invalid, duplicate or cyclic structure element")
            return []
        visited.add(here)
        tag, parent_tag = role(obj), role(parent)
        if tag in {"/TH", "/TD", "/TR", "/LI", "/H2", "/H3"}:
            counts[tag[1:]] += 1
        check(ref(obj.get("/P")) == ancestor, f"{tag}: incorrect structure parent")
        check(tag is not None, "Role missing from structure element")
        if "/ID" in obj:
            key = obj["/ID"]
            check(key not in mapped_ids and ref(ids.get(key)) == here, "Duplicate or missing ID")
            mapped_ids[key] = here
        if tag == "/Table":
            tables.append(obj)
        if tag in {"/TD", "/TH"}:
            check(parent_tag == "/TR", "Cell outside row")
        if tag == "/TR":
            check(parent_tag in {"/Table", "/THead", "/TBody", "/TFoot"}, "Row outside table")
        if tag == "/LI":
            check(parent_tag == "/L", "List item outside list")
            children = [role(k) for k in items(obj.get("/K"))]
            check("/LBody" in children, "List item missing body")
        if tag in {"/Lbl", "/LBody"}:
            check(parent_tag == "/LI", "List component outside list item")
        if tag == "/Figure":
            check(bool(obj.get("/Alt") or obj.get("/ActualText")), "Figure without alternative")
        if tag and re.fullmatch("/H[1-6]", tag):
            headings.append(int(tag[-1]))
        page = pgrefs.get(ref(obj.get("/Pg")), page)
        for kid in items(obj.get("/K")):
            runs[here].extend(walk(kid, obj, page))
        if tag == "/H1":
            title = " ".join(s for _, s, _, _ in runs[here])
            check("highwaybridgeprogram" in re.sub(r"\s", "", title.lower()),
                  "H1 does not contain the report title")
        if tag == "/Link":
            check(bool(runs[here]) and here in objects.values(), "Link missing text or OBJR")
        return runs[here]

    roots = items(tree.get("/K"))
    check(len(roots) == 1 and role(roots[0]) == "/Document", "Expected one root Document")
    for kid in roots:
        walk(kid, tree, None)
    counts.update({"structureElements": len(visited), "tables": len(tables), "h1": headings.count(1)})
    check(len(tables) > 0, "No report tables found")
    check(len(tables) == counts["tableTitles"], "Table count differs from printed summary/detail titles")
    check(headings.count(1) == 1 and headings[0] == 1, "Expected exactly one leading H1")
    check(all(b <= a+1 for a, b in zip(headings, headings[1:])), "Skipped heading level")
    check(set(mapped_ids) == set(ids), "Extraneous IDTree entries")
    for n, t in enumerate(tables, start=1):
        table_check(t, runs, role, attrs, ids, n, check, counts)
    check(counts["amountsInCells"] == counts["amountRuns"], "Amount runs outside fiscal cells")

    def claim(key):
        check(key in parents and key not in keys, "Missing or duplicate parent key")
        keys.add(key)
        return get(parents.get(key))

    for n, p in enumerate(doc.pages, start=1):
        arr = claim(p.get("/StructParents"))
        if not isinstance(arr, list):
            check(False, f"Page {n}: missing parent array")
            continue
        for mid in page_tokens[n]:
            check(mid < len(arr) and (n, mid) in owners and ref(arr[mid]) == owners[n, mid],
                  f"Page {n}: invalid ParentTree association for MCID {mid}")
        for mid, owner in enumerate(arr):
            check(mid in page_tokens[n] or isinstance(get(owner), NullObject),
                  f"Page {n}: stale ParentTree entry for MCID {mid}")
    for key, (n, link) in links_by_ref.items():
        linked = claim(link.get("/StructParent"))
        check(key in objects and ref(linked) == objects[key], f"Page {n}: invalid link association")
        x0, y0, x1, y1 = link["/Rect"]
        crop = doc.pages[n-1].cropbox
        hidden = int(get(link.get("/F", 0))) & 2
        outside = (max(x0, x1) < crop.left or min(x0, x1) > crop.right or
                   max(y0, y1) < crop.bottom or min(y0, y1) > crop.top)
        if not hidden and not outside:
            # Matterhorn 28-012 requires the visible Link annotation's own
            # description, even when the enclosing element has an Alt entry.
            description = get(link.get("/Contents"))
            present = isinstance(description, (TextStringObject, ByteStringObject)) and bool(description.strip())
            check(present, f"Page {n}: visible link missing its own Contents description")
            counts["linksWithContents"] += int(present)
        check(any(page == n and x0-1 <= x <= x1+1 and y0-1 <= y <= y1+1
                  for page, s, x, y in runs[ref(linked)] if s),
              f"Page {n}: link and visible text are in different locations")
    check(keys == set(parents), "Unused or missing ParentTree keys")
    if "/ParentTreeNextKey" in tree:
        check(tree["/ParentTreeNextKey"] > max(parents, default=-1), "Invalid ParentTreeNextKey")


def vera(path, output):
    raw = subprocess.run([path, "--flavour", "ua1", "--format", "xml", output],
                         capture_output=True, check=False)
    xml = ET.fromstring(raw.stdout)
    report = xml.find(".//validationReport")
    if report is None or report.get("jobEndStatus") != "normal":
        raise ValueError("veraPDF could not process the output")
    return {
        "version": xml.find(".//releaseDetails").get("version"),
        "profile": report.get("profileName"),
        "isCompliant": report.get("isCompliant") == "true",
        **{k: int(v) for k, v in report.find("details").attrib.items()},
        "failures": [{**rule.attrib, "description": rule.findtext("description")}
                     for rule in report.findall(".//rule") if rule.get("status") == "failed"],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("original")
    parser.add_argument("output")
    parser.add_argument("mode", choices=["strip", "repair", "full"])
    parser.add_argument("--dpi", type=int, default=96)
    parser.add_argument("--pdfium", action="store_true", help="Also compare PDFium page pixels")
    parser.add_argument("--vera", help="Optional local veraPDF CLI executable")
    parser.add_argument("--expect-ua", choices=["yes", "no", "auto"], default="auto",
                        help="Require a valid PDF/UA-1 identifier, forbid it, or inspect automatically")
    args = parser.parse_args()
    issues, counts = Counter(), Counter()
    identification = None

    def check(ok, issue):
        if not ok:
            issues[issue] += 1

    try:
        doc = compare(args.original, args.output, args.dpi, check, counts)
        identification = ua_identification(doc.root_object, args.mode == "strip",
                                           args.expect_ua, check, counts)
        if args.pdfium:
            pdfium_compare(args.original, args.output, args.dpi, check, counts)
        structural(doc, args.mode == "strip", check, counts)
    except Exception as exc:
        check(False, f"Regression checks incomplete ({type(exc).__name__})")
        if __debug__:
            import traceback
            traceback.print_exc(file=sys.stderr)
    result = {"mode": args.mode, "dpi": args.dpi, "counts": counts, "issues": issues,
              "pdfUaIdentification": identification}
    if args.vera:
        try:
            result["veraPDF"] = vera(args.vera, args.output)
            if args.expect_ua == "yes":
                check(result["veraPDF"]["isCompliant"], "veraPDF PDF/UA-1 machine checks failed")
        except (OSError, ET.ParseError, ValueError, AttributeError) as exc:
            result["veraPDF"] = None
            check(False, f"veraPDF checks incomplete ({type(exc).__name__})")
    result["regressionPass"] = not issues
    print(json.dumps(result, indent=2))
    return int(bool(issues))


if __name__ == "__main__":
    sys.exit(main())
