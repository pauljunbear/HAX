"""Read bounded RGBA previews from Studio. Never fetch weights or persist photo pixels."""
import base64
import json
import sys
import zlib

from PIL import Image
import numpy as np
import torch
from transformers import Sam3Model, Sam3Processor
from transformers.utils import logging

logging.disable_progress_bar()
torch.set_num_threads(5)
DEVICE = "mps" if torch.backends.mps.is_available() else "cpu"
MODEL = "facebook/sam3"
processor = Sam3Processor.from_pretrained(MODEL, local_files_only=True)
model = Sam3Model.from_pretrained(MODEL, local_files_only=True).eval().to(DEVICE)


@torch.inference_mode()
def segment(image, label):
    inputs = processor(images=image.convert("RGB"), text=label, return_tensors="pt").to(DEVICE)
    output = model(**inputs)
    result = processor.post_process_instance_segmentation(
        output, threshold=0.35, mask_threshold=0.5,
        target_sizes=[(image.height, image.width)]
    )[0]
    if not len(result["scores"]):
        return {"empty": True}
    area = result["masks"].bool().any(dim=0).cpu().numpy()
    alpha = np.where(area, np.asarray(image.getchannel("A")), 0).astype(np.uint8)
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
        selection = {"failed": True}
    finally:
        del rgba
    print(json.dumps(selection), flush=True)
