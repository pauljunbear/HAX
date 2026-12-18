"""Read bounded RGBA previews from Studio. Never fetch weights or persist photo pixels."""
import base64
from functools import lru_cache
import json
import sys
import zlib

from PIL import Image
import numpy as np
import torch
from transformers import AutoImageProcessor, AutoModelForDepthEstimation, Sam3Model, Sam3Processor
from transformers.utils import logging

logging.disable_progress_bar()
torch.set_num_threads(5)
DEVICE = "mps" if torch.backends.mps.is_available() else "cpu"
MODEL = "facebook/sam3"
DEPTH = "depth-anything/Depth-Anything-V2-Small-hf"
DEPTH_REVISION = "5426e4f0f36572d16453bbda7a8389317b1bef99"
PLANES = ("Depth near", "Depth middle", "Depth far")


@lru_cache(maxsize=1)
def load_model(depth):
    name = DEPTH if depth else MODEL
    processor_class = AutoImageProcessor if depth else Sam3Processor
    model_class = AutoModelForDepthEstimation if depth else Sam3Model
    options = {"local_files_only": True}
    if depth:
        options.update(revision=DEPTH_REVISION)
    return (processor_class.from_pretrained(name, **options),
            model_class.from_pretrained(name, use_safetensors=True, **options).eval().to(DEVICE))


def depth_band(image, label):
    processor, model = load_model(True)
    # Bound both axes for panoramas. The transformer consumes 14-pixel patches.
    w, h = image.size
    scale = 686 / max(w, h)
    shape = tuple(max(28, round(dim * scale / 14) * 14) for dim in (w, h))
    rgb = image.convert("RGB").resize(shape, Image.Resampling.BICUBIC)
    inputs = processor(images=rgb, do_resize=False, return_tensors="pt").to(DEVICE)
    estimate = model(**inputs).predicted_depth[0].float().cpu().numpy()
    plane = np.asarray(Image.fromarray(estimate).resize((w, h), Image.Resampling.BILINEAR))
    alpha = np.asarray(image.getchannel("A"))
    visible = plane[alpha > 0]
    if not visible.size:
        return np.zeros_like(alpha)
    low, high = np.percentile(visible, [2, 98])
    if not np.isfinite([low, high]).all() or high - low < 1e-5:
        return np.zeros_like(alpha)
    d = (plane - low) / (high - low)
    near = np.clip((d - .55) / .22, 0, 1)
    far = np.clip((.45 - d) / .22, 0, 1)
    band = (near, 1 - near - far, far)[PLANES.index(label)]
    return np.rint(alpha * band).astype(np.uint8)


def subject_area(image, label):
    processor, model = load_model(False)
    inputs = processor(images=image.convert("RGB"), text=label, return_tensors="pt").to(DEVICE)
    output = model(**inputs)
    result = processor.post_process_instance_segmentation(
        output, threshold=0.35, mask_threshold=0.5,
        target_sizes=[(image.height, image.width)]
    )[0]
    if not len(result["scores"]):
        return np.zeros((image.height, image.width), dtype=np.uint8)
    area = result["masks"].bool().any(dim=0).cpu().numpy()
    return np.where(area, np.asarray(image.getchannel("A")), 0).astype(np.uint8)


@torch.inference_mode()
def segment(image, label):
    alpha = depth_band(image, label) if label in PLANES else subject_area(image, label)
    if not alpha.any():
        return {"empty": True}
    mask = Image.fromarray(alpha)
    # Keep the shape portable across browsers, the worker, MCP and saved looks.
    for limit in (768, 576, 384, 256, 160, 128):
        mask.thumbnail((limit, limit), Image.Resampling.BOX)
        encoded = base64.b64encode(zlib.compress(mask.tobytes())).decode("ascii")
        if len(encoded) <= 24576:
            return {"label": label, "width": mask.width, "height": mask.height, "alpha": encoded}
    raise ValueError("Mask exceeds the recipe limit")


for line in sys.stdin.buffer:
    packet = json.loads(line)
    w, h = packet["width"], packet["height"]
    if not (1 <= w <= 1008 and 1 <= h <= 1008):
        break
    rgba = sys.stdin.buffer.read(w * h * 4)
    if len(rgba) != w * h * 4:
        break
    try:
        selection = segment(Image.frombytes("RGBA", (w, h), rgba), packet["label"])
    except Exception as error:
        print(type(error).__name__, file=sys.stderr, flush=True)
        selection = {"failed": True, "depth": packet["label"] in PLANES}
    finally:
        del rgba
    print(json.dumps(selection), flush=True)
