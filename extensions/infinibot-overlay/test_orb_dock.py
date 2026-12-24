"""Unit tests for orb_dock.py (the layer-shell orb's Skydive geometry).

Same cases as apps/desktop/test/orb-dock.test.ts so the Linux orb and the
Electron orb dock to the same pixel.

    python3 -m unittest extensions/infinibot-overlay/test_orb_dock.py
"""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import orb_dock as d  # noqa: E402

A = {"id": 1, "bounds": {"x": 0, "y": 0, "width": 1920, "height": 1080}, "workArea": {"x": 0, "y": 0, "width": 1920, "height": 1040}}
B = {"id": 2, "bounds": {"x": 1920, "y": 0, "width": 2560, "height": 1440}, "workArea": {"x": 1920, "y": 32, "width": 2560, "height": 1408}}
OW, OH = 360, 150


def orb_rect(p):
    return {"x": p["x"], "y": p["y"], "width": OW, "height": OH}


def inside(r, wa):
    return r["x"] >= wa["x"] and r["y"] >= wa["y"] and r["x"] + r["width"] <= wa["x"] + wa["width"] and r["y"] + r["height"] <= wa["y"] + wa["height"]


def R(x, y, w, h):
    return {"x": x, "y": y, "width": w, "height": h}


class ClampInto(unittest.TestCase):
    def test_keeps_inside(self):
        self.assertEqual(d.clamp_into(-50, -50, 100, 100, A["workArea"]), {"x": 0, "y": 0})
        self.assertEqual(d.clamp_into(1900, 1030, 100, 100, A["workArea"]), {"x": 1820, "y": 940})
        self.assertEqual(d.clamp_into(500, 400, 100, 100, A["workArea"]), {"x": 500, "y": 400})

    def test_larger_than_area_pins_top_left(self):
        self.assertEqual(d.clamp_into(300, 300, 3000, 3000, A["workArea"]), {"x": 0, "y": 0})


class DisplayForRect(unittest.TestCase):
    def test_most_overlap(self):
        self.assertEqual(d.display_for_rect(R(2000, 100, 50, 50), [A, B])["id"], 2)
        self.assertEqual(d.display_for_rect(R(1900, 100, 100, 50), [A, B])["id"], 2)

    def test_off_every_display_nearest(self):
        self.assertEqual(d.display_for_rect(R(-400, 100, 50, 50), [A, B])["id"], 1)
        self.assertEqual(d.display_for_rect(R(9000, 100, 50, 50), [A, B])["id"], 2)

    def test_no_displays_raises(self):
        with self.assertRaises(ValueError):
            d.display_for_rect(R(0, 0, 1, 1), [])


class DockPlacement(unittest.TestCase):
    def test_right_with_room_centred(self):
        r = d.dock_placement(R(400, 400, 200, 100), OW, OH, [A, B])
        self.assertEqual(r["side"], "right")
        self.assertEqual(r["x"], 400 + 200 + 18)
        self.assertEqual(r["y"], 450 - 75)
        self.assertEqual(r["displayId"], 1)

    def test_flips_left_at_right_edge(self):
        t = R(1700, 500, 200, 60)
        r = d.dock_placement(t, OW, OH, [A])
        self.assertEqual(r["side"], "left")
        self.assertFalse(d.intersects(orb_rect(r), d.inflate(t, d.TARGET_PAD)))

    def test_below_top_bar(self):
        r = d.dock_placement(R(0, 0, 1920, 60), OW, OH, [A])
        self.assertEqual(r["side"], "below")
        self.assertGreaterEqual(r["y"], 60 + d.TARGET_PAD)

    def test_above_bottom_bar(self):
        r = d.dock_placement(R(0, 960, 1920, 80), OW, OH, [A])
        self.assertEqual(r["side"], "above")
        self.assertLessEqual(r["y"] + OH, 960 - d.TARGET_PAD)

    def test_sweep_never_covers_and_stays_in_work_area(self):
        for x in range(0, 1900, 137):
            for y in range(0, 1000, 113):
                t = R(x, y, 120, 48)
                r = d.dock_placement(t, OW, OH, [A, B])
                self.assertTrue(inside(orb_rect(r), A["workArea"]), (t, r))
                self.assertFalse(d.intersects(orb_rect(r), d.inflate(t, d.TARGET_PAD)), (t, r))

    def test_sweep_docked_strip_size(self):
        for x in range(0, 1900, 151):
            for y in range(0, 1000, 97):
                t = R(x, y, 260, 90)
                r = d.dock_placement(t, d.DOCK_W, d.DOCK_H, [A, B])
                wa = (A if r["displayId"] == 1 else B)["workArea"]
                self.assertTrue(inside({"x": r["x"], "y": r["y"], "width": d.DOCK_W, "height": d.DOCK_H}, wa), (t, r))
                self.assertFalse(d.intersects({"x": r["x"], "y": r["y"], "width": d.DOCK_W, "height": d.DOCK_H}, d.inflate(t, d.TARGET_PAD)))

    def test_multi_monitor_target_display_below_bar(self):
        t = R(1940, 40, 300, 40)
        r = d.dock_placement(t, OW, OH, [A, B])
        self.assertEqual(r["displayId"], 2)
        self.assertTrue(inside(orb_rect(r), B["workArea"]))
        self.assertFalse(d.intersects(orb_rect(r), d.inflate(t, d.TARGET_PAD)))

    def test_fullscreen_target_corner(self):
        r = d.dock_placement(R(0, 0, 1920, 1040), OW, OH, [A])
        self.assertEqual(r["side"], "corner")
        self.assertTrue(inside(orb_rect(r), A["workArea"]))


class RingRect(unittest.TestCase):
    def test_local_coords(self):
        self.assertEqual(d.ring_rect_on_display(R(2000, 100, 50, 40), B), R(80, 100, 50, 40))

    def test_clips_and_none(self):
        self.assertEqual(d.ring_rect_on_display(R(1900, 10, 100, 20), A), R(1900, 10, 20, 20))
        self.assertIsNone(d.ring_rect_on_display(R(5000, 10, 100, 20), A))

    def test_spanning_target_rings_on_both(self):
        t = R(1800, 100, 300, 50)
        self.assertEqual(d.ring_rect_on_display(t, A), R(1800, 100, 120, 50))
        self.assertEqual(d.ring_rect_on_display(t, B), R(0, 100, 180, 50))


class Glide(unittest.TestCase):
    def test_eases_out(self):
        f, t = {"x": 0, "y": 0}, {"x": 100, "y": 200}
        self.assertEqual(d.glide_at(f, t, 0, 300), f)
        self.assertEqual(d.glide_at(f, t, 300, 300), t)
        self.assertEqual(d.glide_at(f, t, 999, 300), t)
        self.assertGreater(d.glide_at(f, t, 150, 300)["x"], 50)
        self.assertEqual(d.glide_at(f, t, 10, 0), t)

    def test_monotonic(self):
        f, t = {"x": 0, "y": 0}, {"x": 500, "y": -300}
        xs = [d.glide_at(f, t, ms, 400)["x"] for ms in range(0, 401, 16)]
        self.assertEqual(xs, sorted(xs))

    def test_duration_bounded(self):
        self.assertEqual(d.glide_duration({"x": 0, "y": 0}, {"x": 0, "y": 0}), 220)
        self.assertEqual(d.glide_duration({"x": 0, "y": 0}, {"x": 5000, "y": 0}), 420)


class Sanitize(unittest.TestCase):
    def test_valid_rounds(self):
        self.assertEqual(d.sanitize_rect({"x": 1.4, "y": 2.6, "width": 10, "height": 20}), R(1, 3, 10, 20))

    def test_rejects_bad(self):
        for bad in (None, "x", [], {"x": 1}, {"x": 1, "y": 1, "width": 0, "height": 5}, {"x": float("nan"), "y": 1, "width": 1, "height": 1},
                    {"x": True, "y": 1, "width": 1, "height": 1}, {"x": 1e6, "y": 1, "width": 1, "height": 1}, {"x": "1", "y": 1, "width": 1, "height": 1}):
            self.assertIsNone(d.sanitize_rect(bad), bad)


class Hyprctl(unittest.TestCase):
    def test_scale_transform_reserved(self):
        mons = [
            {"id": 0, "name": "DP-1", "x": 0, "y": 0, "width": 3840, "height": 2160, "scale": 2.0, "transform": 0, "reserved": [0, 40, 0, 0]},
            {"id": 1, "name": "HDMI-A-1", "x": 1920, "y": 0, "width": 1920, "height": 1080, "scale": 1.0, "transform": 1, "reserved": [0, 0, 0, 0]},
            {"id": 2, "name": "OFF", "x": 0, "y": 0, "width": 10, "height": 10, "disabled": True},
            {"bogus": True},
        ]
        ds = d.displays_from_hyprctl(mons)
        self.assertEqual(len(ds), 2)
        self.assertEqual(ds[0]["bounds"], R(0, 0, 1920, 1080))
        self.assertEqual(ds[0]["workArea"], R(0, 40, 1920, 1040))
        self.assertEqual(ds[1]["bounds"], R(1920, 0, 1080, 1920))  # rotated
        self.assertEqual(d.to_local({"x": 2000, "y": 50}, ds[1]), {"x": 80, "y": 50})


if __name__ == "__main__":
    unittest.main()
