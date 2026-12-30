"""Generated, inert two-page checklist; never a retained production template."""

import io
import zipfile

from PIL import Image

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"
WP = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
PIC = "http://schemas.openxmlformats.org/drawingml/2006/picture"
DECLARATIONS = f'xmlns:w="{W}" xmlns:r="{R}" xmlns:a="{A}" xmlns:wp="{WP}" xmlns:pic="{PIC}"'
MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml."


def package_bytes(parts):
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w", compression=zipfile.ZIP_DEFLATED) as package:
        for name, value in parts.items():
            item = zipfile.ZipInfo(name)
            item.compress_type = zipfile.ZIP_DEFLATED
            package.writestr(item, value.encode() if isinstance(value, str) else value)
    return stream.getvalue()


def _picture(identity, relationship):
    return (
        '<w:drawing><wp:inline><wp:extent cx="914400" cy="914400"/>'
        f'<wp:docPr id="{identity}" name="Synthetic {relationship}"/>'
        f'<a:graphic><a:graphicData uri="{PIC}"><pic:pic>'
        f'<pic:nvPicPr><pic:cNvPr id="{identity}" name="Synthetic {relationship}"/><pic:cNvPicPr/></pic:nvPicPr>'
        f'<pic:blipFill><a:blip r:embed="{relationship}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>'
        '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="914400"/></a:xfrm>'
        '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>'
        "</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>"
    )


def checklist_parts():
    parts = {}
    for extension, color, format_name in (("png", (30, 160, 70), "PNG"), ("jpg", (40, 80, 200), "JPEG")):
        stream = io.BytesIO()
        Image.new("RGB", (8, 8), color).save(stream, format=format_name)
        parts["word/media/marker." + extension] = stream.getvalue()
    definitions = {
        "document": "document.main",
        "header1": "header",
        "footer1": "footer",
        "styles": "styles",
        "numbering": "numbering",
    }
    overrides = "".join(
        f'<Override PartName="/word/{name}.xml" ContentType="{MIME}{kind}+xml"/>' for name, kind in definitions.items()
    )
    parts["[Content_Types].xml"] = (
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/>'
        + overrides
        + "</Types>"
    )
    parts["_rels/.rels"] = (
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        f'<Relationship Id="main" Type="{R}/officeDocument" Target="word/document.xml"/></Relationships>'
    )
    links = [
        ("header", "header", "header1.xml"),
        ("footer", "footer", "footer1.xml"),
        ("styles", "styles", "styles.xml"),
        ("numbering", "numbering", "numbering.xml"),
        ("png", "image", "media/marker.png"),
        ("jpeg", "image", "media/marker.jpg"),
    ]
    parts["word/_rels/document.xml.rels"] = (
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + "".join(f'<Relationship Id="{name}" Type="{R}/{kind}" Target="{target}"/>' for name, kind, target in links)
        + "</Relationships>"
    )
    parts["word/styles.xml"] = (
        f'<w:styles xmlns:w="{W}"><w:style w:type="paragraph" w:default="1" w:styleId="Normal">'
        '<w:name w:val="Normal"/><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr></w:style>'
        '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/>'
        '<w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style></w:styles>'
    )
    parts["word/numbering.xml"] = (
        f'<w:numbering xmlns:w="{W}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">'
        '<w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/>'
        '</w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>'
    )
    parts["word/header1.xml"] = (
        f"<w:hdr {DECLARATIONS}><w:p><w:r><w:t>Header {{{{SER</w:t></w:r><w:r><w:t>IAL}}}}</w:t></w:r></w:p></w:hdr>"
    )
    parts["word/footer1.xml"] = (
        f'<w:ftr {DECLARATIONS}><w:p><w:r><w:t xml:space="preserve">Page </w:t></w:r>'
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PA</w:instrText></w:r>'
        '<w:r><w:instrText>GE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>'
        '<w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>'
        '<w:r><w:t xml:space="preserve"> of </w:t></w:r><w:fldSimple w:instr=" NUMPAGES "><w:r><w:t>2</w:t></w:r></w:fldSimple>'
        "</w:p></w:ftr>"
    )
    parts["word/document.xml"] = (
        f"<w:document {DECLARATIONS}><w:body>"
        '<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>Synthetic Production Checklist</w:t></w:r></w:p>'
        "<w:p><w:r><w:t>Serial {{SER</w:t>" + _picture(1, "png") + "<w:t>IAL}}</w:t></w:r>"
        '<w:r><w:t xml:space="preserve"> / Model {{MODEL}}</w:t></w:r></w:p>'
        '<w:tbl><w:tblPr><w:tblW w:w="8640" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4320"/>'
        '<w:gridCol w:w="4320"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="4320" w:type="dxa"/></w:tcPr>'
        '<w:p><w:r><w:t>Table {{SERIAL}}</w:t></w:r></w:p></w:tc><w:tc><w:tcPr><w:tcW w:w="4320" w:type="dxa"/></w:tcPr>'
        "<w:p><w:r><w:t>Inspect frame</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"
        '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>'
        "<w:r><w:t>Check fasteners</w:t></w:r></w:p>"
        '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="4" w:space="0" w:color="auto"/></w:pBdr></w:pPr>'
        "<w:r><w:t>□ Accepted    Signature:</w:t></w:r></w:p>"
        '<w:p><w:r><w:br w:type="page"/><w:t>Second synthetic page</w:t></w:r></w:p>'
        "<w:p><w:r>" + _picture(2, "jpeg") + "<w:t>Internal JPEG marker</w:t></w:r></w:p>"
        '<w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/>'
        '<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" '
        'w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>'
    )
    return parts


def checklist_bytes():
    return package_bytes(checklist_parts())
