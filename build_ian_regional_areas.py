"""Build the regional cold-cloud chart data from the notebook's cached grids."""

import json
from datetime import datetime
from pathlib import Path

import numpy as np


def build_regional_areas(output_dir):
    assets = output_dir / "assets"
    meta = json.loads((assets / "ian_frames.json").read_text(encoding="utf-8"))
    cache = output_dir / "cache" / meta.get("cache_grid", "")
    bounds = meta["bounds"]
    width, height = meta["width"], meta["height"]
    tile_degrees = 0.5
    columns = round((bounds["lonMax"] - bounds["lonMin"]) / tile_degrees)
    rows = round((bounds["latMax"] - bounds["latMin"]) / tile_degrees)
    tile_width, tile_height = width // columns, height // rows
    if tile_width * columns != width or tile_height * rows != height:
        raise ValueError("The satellite grid must divide evenly into 0.5-degree tiles.")

    lon_res = (bounds["lonMax"] - bounds["lonMin"]) / width
    lat_res = (bounds["latMax"] - bounds["latMin"]) / height
    latitudes = bounds["latMax"] - lat_res * (np.arange(height) + 0.5)
    pixel_area = (111.32 ** 2 * lon_res * lat_res
                  * np.cos(np.deg2rad(latitudes)))[:, None]
    thresholds = meta["thresholds"]
    areas = np.empty((len(meta["frames"]), len(thresholds), rows, columns), dtype="<f4")
    background_time = None
    background = np.full((height, width), np.nan, dtype=np.float32)
    empty = background

    def cache_stamp(value):
        return datetime.fromisoformat(value).strftime("%Y%m%dT%H%M%S")

    for index, frame in enumerate(meta["frames"]):
        conus_time = frame["conus_t"]
        if conus_time != background_time:
            background = (np.load(cache / f"conus_{cache_stamp(conus_time)}.npy")
                          if conus_time else empty)
            background_time = conus_time
        grid = background
        if frame["meso_t"] and frame["src"] in ("M1", "M2"):
            stamp = cache_stamp(frame["meso_t"])
            meso = np.load(cache / f"meso_{stamp}_{frame['src']}.npy")
            grid = np.where(np.isfinite(meso), meso, background)
        for threshold_index, threshold in enumerate(thresholds):
            weighted = (grid < threshold) * pixel_area
            areas[index, threshold_index] = weighted.reshape(
                rows, tile_height, columns, tile_width
            ).sum(axis=(1, 3))

    areas.tofile(assets / "ian_regional_areas.f32")


if __name__ == "__main__":
    build_regional_areas(Path(__file__).resolve().parent / "ian_full_storm_1min")
