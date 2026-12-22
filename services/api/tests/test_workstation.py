"""SPIKE-005: the no-database workstation server runs the Describe → draft flow."""

from __future__ import annotations

import base64
import json
import pathlib
import uuid

import pytest
from fastapi.testclient import TestClient
from pattern_api.workstation import WorkstationConfig, create_app

ROOT = pathlib.Path(__file__).resolve().parents[3]
DRAFTS = ROOT / "fixtures" / "drafts"
TEXT = "A four gore skirt please: waist 60 cm, full length 50 cm, seat 92 cm, belt width 4 cm."


@pytest.fixture
def ws(kernel_cli: str, tmp_path: pathlib.Path) -> tuple[TestClient, dict[str, str], pathlib.Path]:
    web = tmp_path / "web"
    (web / "assets").mkdir(parents=True)
    (web / "index.html").write_text("<!doctype html><title>ui</title>")
    (web / "assets" / "app.js").write_text("console.log(1)")
    cfg = WorkstationConfig(
        kernel_cli=kernel_cli, drafts_dir=str(DRAFTS), web_dir=str(web), data_dir=str(tmp_path / "d")
    )
    c = TestClient(create_app(cfg), base_url="http://127.0.0.1:8080", raise_server_exceptions=False)
    ident = c.get("/v1/evaluation/identity").json()
    assert ident["mode"] == "workstation"
    h = {"X-Tenant-Id": ident["tenant_id"], "X-Actor-Id": ident["actor_id"], "X-Roles": ident["roles"]}
    return c, h, tmp_path / "d"


def test_describe_and_draft_without_a_database(ws: tuple[TestClient, dict[str, str], pathlib.Path]) -> None:
    c, h, data = ws
    r = c.post("/v1/projects", json={"name": "Riya - skirt", "garment_family": "skirt"}, headers=h)
    assert r.status_code == 201, r.text
    pid = r.json()["project_id"]
    assert [p["project_id"] for p in c.get("/v1/projects", headers=h).json()["items"]] == [pid]
    r = c.post(f"/v1/projects/{pid}/assistant/garment-intake", json={"text": TEXT}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["draft"]["draft_id"] == "zarapkar_four_gore_skirt"
    example = json.loads((DRAFTS / "zarapkar_four_gore_skirt" / "inputs_book_example.json").read_text())
    body = {
        "draft_id": "zarapkar_four_gore_skirt",
        "confirmed": True,
        **{k: example[k] for k in ("measurements_mm", "params_mm")},
    }
    r = c.post(f"/v1/projects/{pid}/patterns/draft", json=body, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["report"]["validation_findings"] == ["M1.RESTRICTION.SYNTHETIC"]
    # Only project names are stored — never descriptions or measurements.
    stored = (data / "workstation.json").read_text()
    assert "Riya - skirt" in stored and "waist" not in stored and "measurements" not in stored


def test_intake_reads_values_for_the_garment_the_person_chose(
    ws: tuple[TestClient, dict[str, str], pathlib.Path],
) -> None:
    c, h, _ = ws
    pid = c.post("/v1/projects", json={"name": "Riya", "garment_family": "garment"}, headers=h).json()["project_id"]
    url = f"/v1/projects/{pid}/assistant/garment-intake"
    # "for Riya" names no garment: on its own the assistant asks which one ...
    text = "For Riya: chest 87 cm, waist 68 cm, full length 33 cm"
    assert c.post(url, json={"text": text}, headers=h).json()["status"] == "needs_garment"
    # ... but with the garment chosen on the start page it reads the values for it.
    r = c.post(url, json={"text": text, "draft_id": "zarapkar_saree_blouse"}, headers=h)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["draft"]["draft_id"] == "zarapkar_saree_blouse"
    assert {m["code"]: m["value_mm"] for m in out["measurements"]} == {"chest": 870, "waist": 680, "full_length": 330}
    for bad in ("zarapkar_not_installed", "Bad Id"):
        r = c.post(url, json={"text": text, "draft_id": bad}, headers=h)
        assert r.status_code == 422, r.text


def test_mixed_garments_are_described_and_drafted(ws: tuple[TestClient, dict[str, str], pathlib.Path]) -> None:
    """SPIKE-013: a variety or outfit not in the catalogue is mixed from catalogue drafts."""
    c, h, _ = ws
    pid = c.post("/v1/projects", json={"name": "Mix", "garment_family": "garment"}, headers=h).json()["project_id"]
    url = f"/v1/projects/{pid}/assistant/garment-intake"
    r = c.post(url, json={"text": "salwar kameez, chest 80 cm"}, headers=h)
    assert r.status_code == 200, r.text
    d = r.json()["draft"]
    assert d["draft_id"] == "mix:zarapkar_punjabi_kameez,zarapkar_plain_salwar"
    assert d["display_name"] == "Punjabi kameez + Plain salwar" and d["mixed_from"] and d["checks"]
    assert "g1_full_length" in {m["code"] for m in d["measurements"]} and d["example"]["measurements_mm"]

    # A sleeve swapped in is drafted by the kernel and its fit to the armhole reported.
    r = c.post(url, json={"text": "saree blouse with full sleeves"}, headers=h)
    mixed = r.json()["draft"]
    key = mixed["draft_id"]
    assert key.startswith("mix:zarapkar_saree_blouse;sleeve=")
    assert mixed["display_name"] == "Saree blouse with full sleeve"
    ex = mixed["example"]
    body = {
        "draft_id": key,
        "confirmed": True,
        "measurements_mm": {m["code"]: ex["measurements_mm"][m["code"]] for m in mixed["measurements"]},
        "params_mm": {p["code"]: ex["params_mm"][p["code"]] for p in mixed["parameters"]},
    }
    r = c.post(f"/v1/projects/{pid}/patterns/draft", json=body, headers=h)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["draft_id"] == key and len(out["report"]["pieces"]) == 3
    assert out["fit_notes"] and out["fit_notes"][0].startswith("Sleeve head")
    # Mixes that cannot be made are refused.
    for bad in ("mix:zarapkar_saree_blouse;collar=zarapkar_pyjama", "mix:zarapkar_invented,zarapkar_pyjama"):
        r = c.post(f"/v1/projects/{pid}/patterns/draft", json={**body, "draft_id": bad}, headers=h)
        assert r.status_code == 404, r.text


def test_project_list_survives_a_restart(kernel_cli: str, tmp_path: pathlib.Path) -> None:
    cfg = WorkstationConfig(kernel_cli=kernel_cli, drafts_dir=str(DRAFTS), data_dir=str(tmp_path))
    a = TestClient(create_app(cfg), base_url="http://127.0.0.1")
    tid = a.get("/v1/evaluation/identity").json()["tenant_id"]
    a.post("/v1/projects", json={"name": "Kept", "garment_family": "trouser"}, headers={"X-Tenant-Id": tid})
    b = TestClient(create_app(cfg), base_url="http://127.0.0.1")
    assert b.get("/v1/evaluation/identity").json()["tenant_id"] == tid
    assert b.get("/v1/projects", headers={"X-Tenant-Id": tid}).json()["items"][0]["name"] == "Kept"


def test_refuses_other_hosts_unknown_tenants_and_missing_features(
    ws: tuple[TestClient, dict[str, str], pathlib.Path],
) -> None:
    c, h, _ = ws
    assert c.get("/v1/evaluation/identity", headers={"Host": "attacker.example"}).status_code == 421
    assert c.get("/v1/projects", headers={"X-Tenant-Id": "00000000-0000-4000-8000-000000000000"}).status_code == 404
    assert c.get("/v1/projects").status_code == 404
    r = c.get("/v1/projects/x/body-profiles/latest", headers=h)
    assert r.status_code == 404 and r.json()["code"] == "not_available"
    big = {"Content-Length": str(9 * 1024 * 1024)}
    assert c.post("/v1/projects", content=b"x", headers={**h, **big}).status_code == 413


def test_serves_the_web_ui_without_escaping_its_folder(ws: tuple[TestClient, dict[str, str], pathlib.Path]) -> None:
    c, _, _ = ws
    assert "<title>ui</title>" in c.get("/").text
    assert c.get("/assets/app.js").text == "console.log(1)"
    assert "<title>ui</title>" in c.get("/projects/123/brief").text  # app route → index.html
    assert "<title>ui</title>" in c.get("/../d/workstation.json").text
    assert "root:" not in c.get("/%2e%2e/%2e%2e/etc/passwd").text


def test_point_edits_redraw_and_unknown_points_are_refused(ws: tuple[TestClient, dict[str, str], pathlib.Path]) -> None:
    """SPIKE-006: the editor's recorded moves are replayed by the kernel; the display list names points."""
    c, h, _ = ws
    pid = c.post("/v1/projects", json={"name": "Edit", "garment_family": "skirt"}, headers=h).json()["project_id"]
    example = json.loads((DRAFTS / "zarapkar_four_gore_skirt" / "inputs_book_example.json").read_text())
    values = {k: example[k] for k in ("measurements_mm", "params_mm")}
    base = {"draft_id": "zarapkar_four_gore_skirt", "confirmed": True, **values}

    def measures(body: dict[str, object]) -> dict[str, float]:
        r = c.post(f"/v1/projects/{pid}/patterns/draft", json=body, headers=h)
        assert r.status_code == 200, r.text
        anchors = {a.get("semantic_code") for p in r.json()["display"]["pieces"] for a in p["anchors"]}
        assert {"p1", "p2", "p3", "p5"} <= anchors
        return {m["code"]: m["length_mm"] for m in r.json()["report"]["measures"]}

    before = measures(base)
    after = measures({**base, "point_edits": [{"point": "p2", "dx_mm": 0, "dy_mm": -20}]})
    assert after["centre_seam"] == pytest.approx(before["centre_seam"] + 20, abs=0.01)
    r = c.post(
        f"/v1/projects/{pid}/patterns/draft",
        json={**base, "point_edits": [{"point": "zz", "dx_mm": 1, "dy_mm": 0}]},
        headers=h,
    )
    assert r.status_code == 422 and "zz" in r.json()["message"]


def test_chat_edit_proposals(ws: tuple[TestClient, dict[str, str], pathlib.Path]) -> None:
    c, h, _ = ws
    pid = c.post("/v1/projects", json={"name": "Chat", "garment_family": "skirt"}, headers=h).json()["project_id"]
    r = c.post(
        f"/v1/projects/{pid}/assistant/pattern-edit",
        json={
            "draft_id": "zarapkar_four_gore_skirt",
            "text": "let out the side hem 1 cm",
            "current_mm": {"waist": 660},
        },
        headers=h,
    )
    assert r.status_code == 200, r.text
    (p,) = r.json()["proposals"]
    assert (p["kind"], p["point"], p["dx_mm"], p["dy_mm"]) == ("move_point", "p5", -10.0, 0.0)
    drafts = c.get("/v1/garment-drafts", headers=h).json()["drafts"]
    skirt = next(d for d in drafts if d["draft_id"] == "zarapkar_four_gore_skirt")
    assert {"point": "p5", "label": "Side hem", "out": "left"} in skirt["points"]
    assert skirt["length_measurement"] == "full_length"


def test_new_designs_are_built_and_drafted(ws: tuple[TestClient, dict[str, str], pathlib.Path]) -> None:
    """SPIKE-024: a design no draft or mix covers is built from drafting blocks."""
    c, h, _ = ws
    pid = c.post("/v1/projects", json={"name": "New", "garment_family": "garment"}, headers=h).json()["project_id"]
    text = (
        "Create a fitted dress with a shirt collar, short puff sleeves with cuffs, front ties and a gathered "
        "skirt with side pockets. Bust 86 cm, waist 70 cm."
    )
    r = c.post(f"/v1/projects/{pid}/assistant/garment-intake", json={"text": text}, headers=h)
    assert r.status_code == 200, r.text
    d = r.json()["draft"]
    key = d["draft_id"]
    assert key.startswith("build:dress;") and "collar=shirt" in key and "sleeve=puff" in key
    assert "closure=front_ties" in key and "skirt=gathered" in key and "pockets=yes" in key
    assert d["mixed_from"] and d["checks"]
    ex = d["example"]
    body = {
        "draft_id": key,
        "confirmed": True,
        "measurements_mm": {m["code"]: ex["measurements_mm"][m["code"]] for m in d["measurements"]},
        "params_mm": {p["code"]: ex["params_mm"][p["code"]] for p in d["parameters"]},
    }
    r = c.post(f"/v1/projects/{pid}/patterns/draft", json=body, headers=h)
    assert r.status_code == 200, r.text
    pieces = {p["piece"] if "piece" in p else p.get("code") for p in r.json()["report"]["pieces"]}
    assert len(pieces) >= 9
    # Unknown feature values are refused.
    bad = {**body, "draft_id": key.replace("skirt=gathered", "skirt=bubble")}
    assert c.post(f"/v1/projects/{pid}/patterns/draft", json=bad, headers=h).status_code == 404


def test_cloudflare_tunnel_needs_the_password(ws: tuple[TestClient, dict[str, str], pathlib.Path]) -> None:
    """Visitors through a quick tunnel pass only while sharing, with the password."""
    import base64

    c, h, data = ws
    tun = {"host": "calm-river-1234.trycloudflare.com", "cf-connecting-ip": "203.0.113.9"}
    assert c.get("/health", headers=tun).status_code == 421  # not sharing
    (data / "tunnel-password.txt").write_text("silk-and-zari\n")

    def basic(pw: str) -> dict[str, str]:
        return {**tun, "authorization": "Basic " + base64.b64encode(f"x:{pw}".encode()).decode()}

    r = c.get("/health", headers=tun)
    assert r.status_code == 401 and "Basic" in r.headers["www-authenticate"]
    assert c.get("/health", headers=basic("wrong")).status_code == 401
    assert c.get("/health", headers=basic("silk-and-zari")).status_code == 200
    assert c.get("/v1/garment-drafts", headers={**h, **basic("silk-and-zari")}).status_code == 200
    # Other host names stay refused, password or not.
    assert c.get("/health", headers={**basic("silk-and-zari"), "host": "evil.example.com"}).status_code == 421
    for _ in range(10):
        c.get("/health", headers=basic("guess"))
    assert c.get("/health", headers=basic("silk-and-zari")).status_code == 429
    (data / "tunnel-password.txt").unlink()
    assert c.get("/health", headers={**tun, "cf-connecting-ip": "198.51.100.1"}).status_code == 421


def test_permanent_tunnel_host_is_allowed_only_when_named(
    ws: tuple[TestClient, dict[str, str], pathlib.Path],
) -> None:
    import base64

    c, _, data = ws
    (data / "tunnel-password.txt").write_text("silk-and-zari")
    auth = "Basic " + base64.b64encode(b"x:silk-and-zari").decode()
    own = {"host": "cad.example.com", "authorization": auth}
    assert c.get("/health", headers=own).status_code == 421  # no permanent host set up
    (data / "tunnel-hostname.txt").write_text("CAD.example.com\n")
    assert c.get("/health", headers=own).status_code == 200
    assert c.get("/health", headers={"host": "cad.example.com"}).status_code == 401
    assert c.get("/health", headers={**own, "host": "evil.example.com"}).status_code == 421
    (data / "tunnel-password.txt").unlink()
    assert c.get("/health", headers=own).status_code == 421  # not sharing


def test_suggest_ranks_nearest_garment(ws: tuple[TestClient, dict[str, str], pathlib.Path]) -> None:
    """The semantic picker returns a ranked shortlist for a free-text request."""
    c, h, _ = ws
    r = c.post("/v1/assistant/suggest", json={"text": "a loose A-line dress for a little girl", "k": 3}, headers=h)
    assert r.status_code == 200, r.text
    items = r.json()["items"]
    assert items, "expected at least one suggestion"
    assert items[0]["draft_id"] == "zarapkar_a_line_frock"
    assert items[0]["score"] >= items[-1]["score"]  # ranked
    assert items[0]["matched_terms"]

    # Family filter restricts the shortlist.
    r = c.post("/v1/assistant/suggest", json={"text": "dress", "k": 10, "family": "frock"}, headers=h)
    assert r.status_code == 200, r.text
    assert {i["garment_family"] for i in r.json()["items"]} == {"frock"}

    # Needs the workstation identity header like the other routes (tenant guard → 404).
    assert c.post("/v1/assistant/suggest", json={"text": "dress"}).status_code == 404


def test_measurement_profile_is_saved_and_reused(ws: tuple[TestClient, dict[str, str], pathlib.Path]) -> None:
    """A customer's measurements are stored on the project and read back (made-to-measure)."""
    c, h, _ = ws
    pid = c.post("/v1/projects", json={"name": "Riya", "garment_family": "frock"}, headers=h).json()["project_id"]

    # Empty to begin with.
    r = c.get(f"/v1/projects/{pid}/measurements", headers=h)
    assert r.status_code == 200 and r.json()["measurements_mm"] == {}

    # Save a profile, get it back, and confirm it persists across requests.
    body = {"measurements_mm": {"chest": 860.0, "full_length": 500.0}}
    r = c.put(f"/v1/projects/{pid}/measurements", json=body, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["measurements_mm"] == body["measurements_mm"]
    assert r.json()["updated_at"]
    assert c.get(f"/v1/projects/{pid}/measurements", headers=h).json()["measurements_mm"] == body["measurements_mm"]

    # Out-of-range and bad codes are rejected.
    m = f"/v1/projects/{pid}/measurements"
    assert c.put(m, json={"measurements_mm": {"chest": -1}}, headers=h).status_code == 422
    assert c.put(m, json={"measurements_mm": {"Chest": 860}}, headers=h).status_code == 422

    # Unknown project and missing identity both refuse.
    assert c.get(f"/v1/projects/{uuid.uuid4()}/measurements", headers=h).status_code == 404
    assert c.get(f"/v1/projects/{pid}/measurements").status_code == 404


def test_grading_lists_charts_and_grades_a_garment(ws: tuple[TestClient, dict[str, str], pathlib.Path]) -> None:
    """A size chart is listed and grades a garment across sizes from its base example."""
    c, h, _ = ws
    charts = c.get("/v1/size-charts", headers=h).json()
    assert any(ch["name"] == "kids_frocks" for ch in charts)
    kids = next(ch for ch in charts if ch["name"] == "kids_frocks")
    assert kids["status"] == "sample_unverified"  # not presented as verified

    r = c.get("/v1/garment-drafts/zarapkar_a_line_frock/sizes/kids_frocks", headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert [s["size"] for s in body["sizes"]] == kids["sizes"]
    chests = [s["measurements_mm"]["chest"] for s in body["sizes"]]
    assert chests == sorted(chests) and len(set(chests)) == len(chests)  # grows per size
    base_row = next(s for s in body["sizes"] if s["size"] == body["base_size"])
    assert base_row["measurements_mm"]["chest"] == 560.0  # base = the book example
    assert "chest" in base_row["graded_codes"]

    # Unknown chart or garment → 404; missing identity → 404.
    assert c.get("/v1/garment-drafts/zarapkar_a_line_frock/sizes/nope", headers=h).status_code == 404
    assert c.get("/v1/garment-drafts/nope/sizes/kids_frocks", headers=h).status_code == 404
    assert c.get("/v1/size-charts").status_code == 404


def test_generate_all_sizes_drafts_the_graded_set(ws: tuple[TestClient, dict[str, str], pathlib.Path]) -> None:
    """One call drafts a garment at every size of a chart; each item is a real pattern."""
    c, h, _ = ws
    pid = c.post("/v1/projects", json={"name": "Riya", "garment_family": "frock"}, headers=h).json()["project_id"]
    r = c.post(
        f"/v1/projects/{pid}/patterns/draft-graded",
        json={"draft_id": "zarapkar_a_line_frock", "chart": "kids_frocks"},
        headers=h,
    )
    assert r.status_code == 200, r.text
    body = r.json()
    charts = c.get("/v1/size-charts", headers=h).json()
    kids = next(ch for ch in charts if ch["name"] == "kids_frocks")
    assert [i["size"] for i in body["items"]] == kids["sizes"]
    assert all(i["ok"] for i in body["items"]), [i.get("error") for i in body["items"]]
    for i in body["items"]:
        assert i["result"]["svg"].startswith("<")  # a real SVG per size
        assert i["result"]["package"]["size_bytes"] > 0  # a downloadable package per size

    # Unknown chart → 404.
    assert (
        c.post(
            f"/v1/projects/{pid}/patterns/draft-graded",
            json={"draft_id": "zarapkar_a_line_frock", "chart": "nope"},
            headers=h,
        ).status_code
        == 404
    )


def test_scalar_override_changes_the_seam_allowance(ws: tuple[TestClient, dict[str, str], pathlib.Path]) -> None:
    """Overriding the seam_allowance constant re-drafts with wider allowances."""
    c, h, _ = ws
    pid = c.post("/v1/projects", json={"name": "P", "garment_family": "skirt"}, headers=h).json()["project_id"]
    base_inputs = json.loads((ROOT / "fixtures/drafts/zarapkar_four_gore_skirt/inputs_book_example.json").read_text())
    body = {
        "draft_id": "zarapkar_four_gore_skirt",
        "measurements_mm": base_inputs["measurements_mm"],
        "params_mm": base_inputs.get("params_mm", {}),
        "confirmed": True,
    }
    r0 = c.post(f"/v1/projects/{pid}/patterns/draft", json=body, headers=h)
    assert r0.status_code == 200, r0.text

    def gore_allowances(resp: dict[str, object]) -> set[float]:
        disp = resp["display"]
        pieces = disp["pieces"]  # type: ignore[index]
        gore = next(p for p in pieces if p["piece_code"] == "gore")
        return {s["seam_allowance_mm"] for s in gore["segments"] if s.get("seam_allowance_mm") is not None}

    before = gore_allowances(r0.json())
    draft_url = f"/v1/projects/{pid}/patterns/draft"
    r1 = c.post(draft_url, json={**body, "scalar_overrides": {"seam_allowance": 20.0}}, headers=h)
    assert r1.status_code == 200, r1.text
    after = gore_allowances(r1.json())
    assert 10.0 in before and 20.0 in after and 10.0 not in after  # 1 cm seams became 2 cm
    # A bad override value is rejected by validation.
    bad = c.post(draft_url, json={**body, "scalar_overrides": {"seam_allowance": -1}}, headers=h)
    assert bad.status_code == 422


def test_export_dxf_returns_a_dxf_file(ws: tuple[TestClient, dict[str, str], pathlib.Path]) -> None:
    """A drafted pattern can be exported to DXF for other CAD tools."""
    c, h, _ = ws
    pid = c.post("/v1/projects", json={"name": "P", "garment_family": "skirt"}, headers=h).json()["project_id"]
    base = json.loads((ROOT / "fixtures/drafts/zarapkar_four_gore_skirt/inputs_book_example.json").read_text())
    body = {
        "draft_id": "zarapkar_four_gore_skirt",
        "measurements_mm": base["measurements_mm"],
        "params_mm": base.get("params_mm", {}),
        "confirmed": True,
    }
    r = c.post(f"/v1/projects/{pid}/patterns/export-dxf", json=body, headers=h)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["filename"].endswith(".dxf") and out["size_bytes"] > 0
    dxf = base64.b64decode(out["data_base64"])
    assert b"SECTION" in dxf and b"EOF" in dxf  # a real DXF document
    # Needs identity like the other routes.
    assert c.post(f"/v1/projects/{pid}/patterns/export-dxf", json=body).status_code == 404
