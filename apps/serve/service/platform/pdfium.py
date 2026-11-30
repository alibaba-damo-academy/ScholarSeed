"""Single-request, single-threaded PDFium process entry point."""

from __future__ import annotations

import argparse
import base64
import ctypes
import json
import sys
import unicodedata
from collections.abc import Callable, Sequence
from contextlib import closing
from io import BytesIO
from typing import Any, cast

import pdfplumber
import pypdfium2
import pypdfium2.raw as pdfium
from PIL import Image

from service.platform.pdf import (
    PDF_WORKER_MAXIMUM_INPUT_BYTES,
    PDF_WORKER_MAXIMUM_OUTPUT_BYTES,
    PDF_WORKER_OPERATION_OPTION,
    PDF_WORKER_PARAMETERS_OPTION,
    UTF8_ENCODING,
    PdfDocumentError,
    PdfNativeOperation,
    PdfRect,
    pdf_page_layout,
)

PDF_IMAGE_OBJECT_TYPE = int(getattr(pdfium, "FPDF_PAGEOBJ_IMAGE"))
PDF_IMAGE_FORMAT = "PNG"
PDF_IMAGE_MODE = "RGB"
PDF_SUCCESS_EXIT = 0
PDF_FAILURE_EXIT = 1
# The SDK's raw re-export does not declare these native functions in its type surface.
PDF_PAGE_TO_DEVICE = cast(Callable[..., int], getattr(pdfium, "FPDF_PageToDevice"))
PDF_TEXT_GET_UNICODE = cast(Callable[[Any, int], int], getattr(pdfium, "FPDFText_GetUnicode"))
PDF_LINE_COORDINATE_SCALE = 1_000_000


def _pages(document: pypdfium2.PdfDocument, page_numbers: Sequence[int] | None) -> Sequence[int]:
    if page_numbers is None:
        return range(1, len(document) + 1)
    if not isinstance(page_numbers, (list, tuple, range)) or any(
        isinstance(page, bool) or not isinstance(page, int) or page < 1 or page > len(document)
        for page in page_numbers
    ):
        raise PdfDocumentError("pdf_page_invalid")
    return page_numbers


def image_bounds(
    payload: bytes, page_numbers: Sequence[int] | None = None
) -> tuple[tuple[PdfRect, ...], ...]:
    with pypdfium2.PdfDocument(payload, password="") as document:
        result = []
        for page_number in _pages(document, page_numbers):
            with closing(document[page_number - 1]) as page:
                page.set_rotation(0)
                _width, height = page.get_size()
                bounds = []
                for image in page.get_objects(filter=(PDF_IMAGE_OBJECT_TYPE,)):
                    x0, y0, x1, y1 = image.get_bounds()
                    bounds.append(PdfRect(x0, height - y1, x1, height - y0))
                result.append(tuple(bounds))
        return tuple(result)


def _text(payload: bytes, page_numbers: Sequence[int] | None) -> list[str]:
    with pypdfium2.PdfDocument(payload, password="") as document:
        result = []
        total_bytes = 0
        for page_number in _pages(document, page_numbers):
            with closing(document[page_number - 1]) as page:
                with closing(page.get_textpage()) as textpage:
                    text = textpage.get_text_bounded().replace("\r\n", "\n")
            total_bytes += len(text.encode(UTF8_ENCODING))
            if total_bytes > PDF_WORKER_MAXIMUM_OUTPUT_BYTES:
                raise PdfDocumentError("pdf_worker_output_too_large")
            result.append(text)
        return result


def _line_key(value: str) -> str:
    # Geometry comes from the same engine as document text; ignore encoding-only noise.
    return "".join(
        char for char in unicodedata.normalize("NFKD", value).casefold() if char.isalnum()
    )


def _line_quad(page: pypdfium2.PdfPage, rectangle: tuple[float, ...]) -> list[float] | None:
    left, bottom, right, top = rectangle
    points = []
    for x, y in ((left, bottom), (right, top)):
        device_x, device_y = ctypes.c_int(), ctypes.c_int()
        if not PDF_PAGE_TO_DEVICE(
            page.raw,
            0,
            0,
            PDF_LINE_COORDINATE_SCALE,
            PDF_LINE_COORDINATE_SCALE,
            0,
            x,
            y,
            ctypes.byref(device_x),
            ctypes.byref(device_y),
        ):
            raise PdfDocumentError("pdf_line_geometry_invalid")
        points.append(
            (device_x.value / PDF_LINE_COORDINATE_SCALE, device_y.value / PDF_LINE_COORDINATE_SCALE)
        )
    quad = [
        max(0.0, min(p[0] for p in points)),
        max(0.0, min(p[1] for p in points)),
        min(1.0, max(p[0] for p in points)),
        min(1.0, max(p[1] for p in points)),
    ]
    return quad if quad[2] > quad[0] and quad[3] > quad[1] else None


def _lines(payload: bytes, page_numbers: Sequence[int] | None) -> list[dict]:
    result = []
    with pypdfium2.PdfDocument(payload, password="") as document:
        for number in _pages(document, page_numbers):
            with closing(document[number - 1]) as page, closing(page.get_textpage()) as textpage:
                text = textpage.get_text_bounded().replace("\r\n", "\n")
                native, indices = [], []
                for index in range(textpage.count_chars()):
                    value = _line_key(chr(PDF_TEXT_GET_UNICODE(textpage.raw, index)))
                    native.append(value)
                    indices.extend([index] * len(value))
                characters = "".join(native)
                aligned = characters == _line_key(text)
                textpage.count_rects()
                offset, lines = 0, []
                for line_number, line in enumerate(text.split("\n"), 1):
                    key = _line_key(line)
                    start = offset if aligned else characters.find(key) if key else -1
                    if not aligned and key and characters.count(key) != 1:
                        start = -1
                    quads = []
                    if key and start >= 0:
                        first, last = indices[start], indices[start + len(key) - 1]
                        count = textpage.count_rects(first, last - first + 1)
                        for rectangle_index in range(count):
                            quad = _line_quad(page, textpage.get_rect(rectangle_index))
                            if quad:
                                quads.append(quad)
                    lines.append({"number": line_number, "text": line, "quads": quads})
                    offset += len(key)
                result.append({"page": number, "text": text, "lines": lines})
    return result


def _render(payload: bytes, page_number: int, scale: float) -> str:
    if scale <= 0:
        raise PdfDocumentError("pdf_render_invalid")
    with pypdfium2.PdfDocument(payload, password="") as document:
        _pages(document, [page_number])
        with closing(document[page_number - 1]) as page:
            renderPage = cast(Callable[[float], pypdfium2.PdfBitmap], page.render)
            with closing(renderPage(scale)) as bitmap:
                with bitmap.to_pil() as view:
                    image = view.convert(PDF_IMAGE_MODE)
            with image, BytesIO() as output:
                image.save(output, format=PDF_IMAGE_FORMAT)
                if output.tell() > PDF_WORKER_MAXIMUM_OUTPUT_BYTES:
                    raise PdfDocumentError("pdf_worker_output_too_large")
                return base64.b64encode(output.getvalue()).decode("ascii")


def _execute(payload: bytes, operation: PdfNativeOperation, parameters: dict[str, Any]) -> Any:
    if operation is PdfNativeOperation.INFO:
        with pypdfium2.PdfDocument(payload, password="") as document:
            return len(document)
    if operation is PdfNativeOperation.TEXT:
        return _text(payload, parameters.get("page_numbers"))
    if operation is PdfNativeOperation.LINES:
        return _lines(payload, parameters.get("page_numbers"))
    if operation is PdfNativeOperation.IMAGES:
        return [
            [[rect.x0, rect.top, rect.x1, rect.bottom] for rect in page]
            for page in image_bounds(payload, parameters.get("page_numbers"))
        ]
    if operation is PdfNativeOperation.TABLE:
        with pdfplumber.open(BytesIO(payload)) as document:
            page = document.pages[parameters["page_number"] - 1]
            x0, y0, x1, y1 = parameters["quad"]
            crop = page.crop((x0 * page.width, y0 * page.height, x1 * page.width, y1 * page.height))
            grids = [table.extract() for table in crop.find_tables()]
            grids = [
                rows
                for rows in grids
                if len(rows) >= 2 and all(sum(bool(cell) for cell in row) >= 2 for row in rows)
            ]
            text = ""
            if grids:
                text = "\n".join(
                    " | ".join(" ".join((cell or "").split()) for cell in row)
                    for rows in grids
                    for row in rows
                )
            elif parameters["allow_unruled"]:
                value = crop.extract_text(layout=True, **parameters["layout_settings"]) or ""
                lines = [line.rstrip() for line in value.splitlines() if line.strip()]
                if len(lines) >= 2:
                    text = "\n".join(lines)
            return {"text": text, "partial": bool(crop.images) if text else False}
    if operation is PdfNativeOperation.PREVIEW:
        layout = pdf_page_layout(payload, parameters["page_number"])
        scale = parameters["scale"]
        x0, y0, x1, y1 = parameters["quad"]
        rendered = _render(payload, parameters["page_number"], scale)
        with Image.open(BytesIO(base64.b64decode(rendered))) as image:
            with image.crop(
                (
                    round(x0 * layout.width * scale),
                    round(y0 * layout.height * scale),
                    round(x1 * layout.width * scale),
                    round(y1 * layout.height * scale),
                )
            ) as crop:
                crop.thumbnail((parameters["max_edge"], parameters["max_edge"]))
                with BytesIO() as output:
                    crop.save(output, format="JPEG", quality=parameters["quality"])
                    return base64.b64encode(output.getvalue()).decode("ascii")
    if operation is PdfNativeOperation.RENDER:
        return _render(payload, parameters["page_number"], parameters["scale"])
    raise PdfDocumentError("pdf_worker_operation_invalid")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument(PDF_WORKER_OPERATION_OPTION, type=PdfNativeOperation, required=True)
    parser.add_argument(PDF_WORKER_PARAMETERS_OPTION, default="{}")
    arguments = parser.parse_args()
    try:
        payload = sys.stdin.buffer.read(PDF_WORKER_MAXIMUM_INPUT_BYTES + 1)
        if len(payload) > PDF_WORKER_MAXIMUM_INPUT_BYTES:
            raise PdfDocumentError("pdf_document_too_large")
        parameters = json.loads(arguments.parameters)
        if not isinstance(parameters, dict):
            raise PdfDocumentError("pdf_worker_parameters_invalid")
        response = {"ok": True, "result": _execute(payload, arguments.operation, parameters)}
        encoded = json.dumps(response, ensure_ascii=False, allow_nan=False).encode(UTF8_ENCODING)
        if len(encoded) > PDF_WORKER_MAXIMUM_OUTPUT_BYTES:
            raise PdfDocumentError("pdf_worker_output_too_large")
        sys.stdout.buffer.write(encoded)
        return PDF_SUCCESS_EXIT
    except Exception as error:
        message = str(error) if isinstance(error, PdfDocumentError) else "pdf_document_invalid"
        sys.stderr.write(f"PDF worker failed: {type(error).__name__}: {error}\n")
        sys.stdout.buffer.write(json.dumps({"ok": False, "error": message}).encode(UTF8_ENCODING))
        return PDF_FAILURE_EXIT


if __name__ == "__main__":
    sys.exit(main())
