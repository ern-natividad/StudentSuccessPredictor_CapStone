import ExcelJS from "exceljs";

const COLORS = {
  maroon: "FF8B0000",
  maroonLight: "FFFFF5F5",
  text: "FF1E293B",
  muted: "FF64748B",
  white: "FFFFFFFF",
  border: "FFE2E8F0",
  zebra: "FFF8FAFC",
  required: "FFB42318",
  optional: "FF475569",
};

const border = {
  top: { style: "thin", color: { argb: COLORS.border } },
  left: { style: "thin", color: { argb: COLORS.border } },
  bottom: { style: "thin", color: { argb: COLORS.border } },
  right: { style: "thin", color: { argb: COLORS.border } },
};

const downloadBlob = (blob, fileName) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
};

const styleCell = (cell, { size = 10, bold = false, color = COLORS.text } = {}) => {
  cell.font = { name: "Calibri", size, bold, color: { argb: color } };
  cell.alignment = { vertical: "middle", wrapText: true };
};

export const downloadImportTemplate = async ({
  fileName,
  sheetName,
  title,
  description,
  columns,
  instructions,
}) => {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "WMSU HAWKS Student Success Predictor";
  workbook.created = new Date();
  workbook.modified = new Date();

  const entrySheet = workbook.addWorksheet(sheetName, {
    properties: { tabColor: COLORS.maroon },
    views: [{ state: "frozen", ySplit: 1, showGridLines: false }],
  });
  entrySheet.columns = columns.map(({ header, width }) => ({
    header,
    width,
  }));
  entrySheet.getRow(1).height = 34;
  entrySheet.getRow(1).eachCell((cell) => {
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: COLORS.maroon },
    };
    styleCell(cell, { size: 10, bold: true, color: COLORS.white });
    cell.border = border;
  });

  for (let rowNumber = 2; rowNumber <= 51; rowNumber += 1) {
    const row = entrySheet.getRow(rowNumber);
    row.height = 25;
    columns.forEach((column, columnIndex) => {
      const cell = row.getCell(columnIndex + 1);
      cell.numFmt = column.format || "@";
      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: rowNumber % 2 === 0 ? COLORS.white : COLORS.zebra },
      };
      styleCell(cell, { size: 10 });
      cell.border = border;
    });
  }
  entrySheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 51, column: columns.length },
  };

  const guideSheet = workbook.addWorksheet("Instructions", {
    properties: { tabColor: "FF94A3B8" },
    views: [{ showGridLines: false }],
  });
  guideSheet.columns = [
    { width: 25 },
    { width: 20 },
    { width: 58 },
    { width: 36 },
  ];
  guideSheet.mergeCells("A1:D1");
  guideSheet.getCell("A1").value = title;
  guideSheet.getCell("A1").fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: COLORS.maroon },
  };
  styleCell(guideSheet.getCell("A1"), {
    size: 16,
    bold: true,
    color: COLORS.white,
  });
  guideSheet.getRow(1).height = 34;

  guideSheet.mergeCells("A2:D2");
  guideSheet.getCell("A2").value = description;
  styleCell(guideSheet.getCell("A2"), { size: 11, color: COLORS.muted });
  guideSheet.getRow(2).height = 34;

  guideSheet.mergeCells("A4:D4");
  guideSheet.getCell("A4").value = "Before you begin";
  guideSheet.getCell("A4").fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: COLORS.maroonLight },
  };
  styleCell(guideSheet.getCell("A4"), {
    size: 11,
    bold: true,
    color: COLORS.maroon,
  });
  guideSheet.getRow(4).height = 24;

  instructions.forEach((instruction, index) => {
    const row = guideSheet.getRow(index + 5);
    guideSheet.mergeCells(index + 5, 1, index + 5, 4);
    row.getCell(1).value = `-  ${instruction}`;
    styleCell(row.getCell(1), { size: 10, color: COLORS.text });
    row.height = 26;
  });

  const headerRowNumber = instructions.length + 6;
  const fieldHeaders = ["Column", "Requirement", "What to enter", "Example"];
  const fieldHeaderRow = guideSheet.getRow(headerRowNumber);
  fieldHeaderRow.height = 26;
  fieldHeaders.forEach((header, index) => {
    const cell = fieldHeaderRow.getCell(index + 1);
    cell.value = header;
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: COLORS.maroon },
    };
    styleCell(cell, { size: 10, bold: true, color: COLORS.white });
    cell.border = border;
  });

  columns.forEach((column, index) => {
    const row = guideSheet.getRow(headerRowNumber + index + 1);
    row.height = 34;
    const values = [
      column.header,
      column.requirement || "As applicable",
      column.description || "",
      column.example || "",
    ];
    values.forEach((value, cellIndex) => {
      const cell = row.getCell(cellIndex + 1);
      cell.value = value;
      styleCell(cell, {
        size: 10,
        bold: cellIndex === 0,
        color:
          cellIndex === 1 && column.requirement === "Required"
            ? COLORS.required
            : cellIndex === 1
              ? COLORS.optional
              : COLORS.text,
      });
      cell.border = border;
      if (index % 2 === 1) {
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: COLORS.zebra },
        };
      }
    });
  });
  guideSheet.views = [{ state: "frozen", ySplit: headerRowNumber, showGridLines: false }];

  const buffer = await workbook.xlsx.writeBuffer();
  downloadBlob(
    new Blob([buffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }),
    fileName,
  );
};
