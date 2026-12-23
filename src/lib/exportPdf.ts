import { jsPDF } from 'jspdf';
import type { GapReport, GroundingStatus, RoadmapReport } from '../types';

function safeText(input: string): string {
  return (input || '')
    .replace(/[\u2014\u2013]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2022/g, '-')
    .replace(/[^\x09\x0A\x0D\x20-\x7E]/g, ' ');
}

function resolvePdfGroundingLabel(
  gapReport: GapReport,
  roadmap: RoadmapReport,
  groundingStatus?: GroundingStatus,
): { title: string; badge: string; isFallback: boolean } {
  const hasVerifiedLinks =
    gapReport.verifiedSources.length > 0 || roadmap.verifiedSources.length > 0;
  if (groundingStatus === 'cached') {
    return hasVerifiedLinks
      ? {
          title: 'TaleemPath AI - Career & Scholarship Roadmap',
          badge: 'Cached Result (Verified Links Included)',
          isFallback: false,
        }
      : {
          title: 'TaleemPath AI - Career & Scholarship Roadmap',
          badge: 'Cached Result (Fast AI Fallback - No Web Links)',
          isFallback: true,
        };
  }
  if (
    groundingStatus === 'fallback_no_search' ||
    gapReport.groundingStatus === 'fallback_no_search' ||
    (!hasVerifiedLinks && gapReport.groundingMode === 'standard_ai')
  ) {
    return {
      title: 'TaleemPath AI - Career & Scholarship Roadmap',
      badge: 'Fast AI Fallback (Search Grounding Unavailable)',
      isFallback: true,
    };
  }
  return {
    title: 'TaleemPath AI - Verified Career & Scholarship Roadmap',
    badge: 'Live Google Search Grounded',
    isFallback: false,
  };
}

export function downloadRoadmapPdf(
  targetGoal: string,
  gapReport: GapReport,
  roadmap: RoadmapReport,
  groundingStatus?: GroundingStatus,
): void {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 14;
  const topMargin = 15; // Clean top breathing room on pages 2+
  const bottomMargin = 15; // Reserve space for page footer
  const usableWidth = pageWidth - margin * 2;
  const maxY = pageHeight - bottomMargin;
  let y = 14;

  const pdfMeta = resolvePdfGroundingLabel(gapReport, roadmap, groundingStatus);

  const startNewPage = () => {
    doc.addPage();
    y = topMargin;
  };

  const ensureSpace = (needed: number) => {
    if (y + needed > maxY) {
      startNewPage();
    }
  };

  const measureLines = (
    text: string,
    fontSize: number,
    style: 'normal' | 'bold' | 'italic',
    width = usableWidth,
  ): string[] => {
    doc.setFont('helvetica', style);
    doc.setFontSize(fontSize);
    return doc.splitTextToSize(safeText(text), width) as string[];
  };

  const writeWrapped = (
    text: string,
    fontSize: number,
    style: 'normal' | 'bold' | 'italic',
    color: [number, number, number],
    lineHeight = 4.6,
    indent = 0,
  ) => {
    const lines = measureLines(text, fontSize, style, usableWidth - indent);
    doc.setFont('helvetica', style);
    doc.setFontSize(fontSize);
    doc.setTextColor(...color);
    for (const line of lines) {
      ensureSpace(lineHeight + 1.2);
      doc.text(line, margin + indent, y);
      y += lineHeight;
    }
  };

  // Header Banner
  doc.setFillColor(15, 61, 110);
  doc.roundedRect(margin, 10, usableWidth, 25, 3, 3, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(255, 255, 255);
  doc.text(pdfMeta.title, margin + 6, 18.8);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.2);
  doc.setTextColor(219, 234, 254);
  const subtitle = safeText(`Target: ${targetGoal}   |   Readiness Score: ${gapReport.matchScore}%`);
  doc.text(doc.splitTextToSize(subtitle, usableWidth - 12)[0] || subtitle, margin + 6, 25);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(pdfMeta.isFallback ? 254 : 187, pdfMeta.isFallback ? 243 : 247, pdfMeta.isFallback ? 199 : 208);
  doc.text(safeText(`Grounding Status: ${pdfMeta.badge}`), margin + 6, 31);
  y = 42;

  // Section 1: Summary
  writeWrapped('1. Candidate Assessment & Skill Gaps', 11.5, 'bold', [15, 61, 110], 6);
  writeWrapped(gapReport.candidateSummary, 9.2, 'normal', [30, 41, 59], 4.5);
  y += 1.5;
  writeWrapped(`Market Context: ${gapReport.marketContext}`, 8.8, 'italic', [71, 85, 105], 4.3);
  y += 2;

  if (pdfMeta.isFallback && gapReport.groundingNote) {
    const noteLines = measureLines(gapReport.groundingNote, 8, 'normal', usableWidth - 8);
    const noteHeight = noteLines.length * 3.8 + 4.8;
    ensureSpace(noteHeight + 3);
    doc.setFillColor(255, 251, 235);
    doc.setDrawColor(252, 211, 77);
    doc.roundedRect(margin, y - 1, usableWidth, noteHeight, 2, 2, 'FD');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(146, 64, 14);
    let ny = y + 3.3;
    for (const line of noteLines) {
      doc.text(line, margin + 4, ny);
      ny += 3.8;
    }
    y += noteHeight + 3;
  }

  ensureSpace(14);
  writeWrapped('Priority Missing Skills:', 9.2, 'bold', [153, 27, 27], 4.9);
  for (const item of gapReport.missingSkills) {
    writeWrapped(`- ${item}`, 8.7, 'normal', [51, 65, 85], 4.2, 3);
  }
  y += 1.8;

  ensureSpace(14);
  writeWrapped('Recommended CV Improvements:', 9.2, 'bold', [15, 61, 110], 4.9);
  for (const item of gapReport.cvWeaknesses) {
    writeWrapped(`- ${item}`, 8.7, 'normal', [51, 65, 85], 4.2, 3);
  }
  y += 4;

  // Section 2: Roadmap (keep section heading + overview with at least first card header)
  ensureSpace(24);
  writeWrapped('2. Personalized 8-Week Action Plan', 11.5, 'bold', [15, 61, 110], 6);
  writeWrapped(roadmap.overview, 8.9, 'normal', [71, 85, 105], 4.4);
  y += 2.8;

  // Render each week card atomically (like CSS break-inside: avoid)
  for (const week of roadmap.weeks) {
    const padX = 3.8;
    const innerWidth = usableWidth - padX * 2;
    const headerLines = measureLines(`${week.period}: ${week.focus}`, 9.6, 'bold', innerWidth);
    const taskLinesList = week.tasks.map((task) =>
      measureLines(`- ${task}`, 8.7, 'normal', innerWidth - 2),
    );
    const resourcePrefix = week.resourceUrl ? 'Verified Resource' : 'Suggested Topic / Resource';
    const resourceText = `${resourcePrefix}: ${week.freeResource}${week.resourceUrl ? ` (${week.resourceUrl})` : ''}`;
    const resourceLines = measureLines(resourceText, 8.1, 'italic', innerWidth);
    const deliverableLines = measureLines(`Deliverable: ${week.deliverable}`, 8.5, 'bold', innerWidth);

    const headerBarHeight = Math.max(7.2, headerLines.length * 4.4 + 2.8);
    const tasksHeight = taskLinesList.reduce((sum, ls) => sum + ls.length * 4.05 + 0.5, 0);
    const cardHeight =
      headerBarHeight +
      3.0 +
      tasksHeight +
      1.3 +
      resourceLines.length * 3.85 +
      1.2 +
      deliverableLines.length * 4.05 +
      3.0;

    ensureSpace(cardHeight + 2.5);

    // Card outer border
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(203, 213, 225);
    doc.roundedRect(margin, y, usableWidth, cardHeight, 2, 2, 'FD');

    // Card header bar
    doc.setFillColor(239, 246, 255);
    doc.roundedRect(margin, y, usableWidth, headerBarHeight, 2, 2, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.6);
    doc.setTextColor(15, 61, 110);
    let cy = y + 4.8;
    for (const hl of headerLines) {
      doc.text(hl, margin + padX, cy);
      cy += 4.4;
    }

    cy = y + headerBarHeight + 3.6;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.7);
    doc.setTextColor(30, 41, 59);
    for (const tLines of taskLinesList) {
      for (const tl of tLines) {
        doc.text(tl, margin + padX + 1.5, cy);
        cy += 4.05;
      }
      cy += 0.5;
    }

    cy += 0.9;
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8.1);
    doc.setTextColor(week.resourceUrl ? 29 : 71, week.resourceUrl ? 78 : 85, week.resourceUrl ? 216 : 105);
    for (const rl of resourceLines) {
      doc.text(rl, margin + padX, cy);
      cy += 3.85;
    }

    cy += 1.1;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(21, 128, 61);
    for (const dl of deliverableLines) {
      doc.text(dl, margin + padX, cy);
      cy += 4.05;
    }

    y += cardHeight + 3.2;
  }

  // Section 3: Recommended Capstone Project (atomic card)
  if (roadmap.recommendedCapstoneProject) {
    const capHeading = '3. Recommended Capstone Project';
    const capBodyLines = measureLines(roadmap.recommendedCapstoneProject, 8.9, 'normal', usableWidth - 8);
    const capCardHeight = 9.5 + capBodyLines.length * 4.3 + 3;

    if (y + 3.5 + capCardHeight > maxY) {
      startNewPage();
    } else {
      y += 3.5;
    }

    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(191, 219, 254);
    doc.roundedRect(margin, y, usableWidth, capCardHeight, 2.2, 2.2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.6);
    doc.setTextColor(15, 61, 110);
    doc.text(capHeading, margin + 4, y + 6.4);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.9);
    doc.setTextColor(30, 41, 59);
    let capY = y + 11.4;
    for (const line of capBodyLines) {
      doc.text(line, margin + 4, capY);
      capY += 4.3;
    }
    y += capCardHeight + 4;
  }

  // Section 4: Recommended Credentials (atomic block sized with wrapped lines)
  if (roadmap.recommendedCertifications.length > 0) {
    const certLabels = roadmap.recommendedCertifications.map(
      (cert) => `- ${cert.name} (${cert.provider})${cert.url ? ` - ${cert.url}` : ''}`,
    );
    const totalCertLines = certLabels.reduce(
      (sum, label) => sum + measureLines(label, 8.5, 'normal', usableWidth - 2).length,
      0,
    );
    const certLinesHeight = totalCertLines * 4.2 + 9;
    ensureSpace(certLinesHeight);
    y += 1.5;
    writeWrapped('4. Recommended Credentials & Exams', 10.6, 'bold', [15, 61, 110], 5.6);
    for (const label of certLabels) {
      writeWrapped(label, 8.5, 'normal', [51, 65, 85], 4.2, 2);
    }
    y += 3;
  }

  // Section 5: Verified Web Sources
  const allSources = [...roadmap.verifiedSources, ...gapReport.verifiedSources].filter(
    (src, idx, arr) => arr.findIndex((x) => x.url === src.url) === idx,
  );
  if (allSources.length > 0) {
    const sectionNum = roadmap.recommendedCertifications.length > 0 ? 5 : 4;
    ensureSpace(18);
    y += 1.5;
    writeWrapped(`${sectionNum}. Verified Web Sources`, 10.6, 'bold', [15, 61, 110], 5.6);
    for (const src of allSources.slice(0, 10)) {
      writeWrapped(`- ${src.title}: ${src.url}`, 8, 'normal', [71, 85, 105], 3.9, 2);
    }
  }

  // Consistent footers with page numbers on every page
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setDrawColor(226, 232, 240);
    doc.line(margin, pageHeight - 10.5, pageWidth - margin, pageHeight - 10.5);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(100, 116, 139);
    doc.text('Generated by TaleemPath AI', margin, pageHeight - 6.5);
    doc.text(`Page ${p} of ${totalPages}`, pageWidth - margin, pageHeight - 6.5, { align: 'right' });
  }

  const slug = safeText(targetGoal).toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 32);
  doc.save(`TaleemPath_AI_Roadmap_${slug || 'plan'}.pdf`);
}
