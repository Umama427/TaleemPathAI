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
  const margin = 15;
  const topMargin = 20; // Generous top breathing room on pages 2+
  const bottomMargin = 18; // Reserve space for page footer
  const usableWidth = pageWidth - margin * 2;
  const maxY = pageHeight - bottomMargin;
  let y = 16;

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
    lineHeight = 5.0,
    indent = 0,
  ) => {
    const lines = measureLines(text, fontSize, style, usableWidth - indent);
    doc.setFont('helvetica', style);
    doc.setFontSize(fontSize);
    doc.setTextColor(...color);
    for (const line of lines) {
      ensureSpace(lineHeight + 1.5);
      doc.text(line, margin + indent, y);
      y += lineHeight;
    }
  };

  // Header Banner
  doc.setFillColor(15, 61, 110);
  doc.roundedRect(margin, 12, usableWidth, 27, 3, 3, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14.5);
  doc.setTextColor(255, 255, 255);
  doc.text(pdfMeta.title, margin + 6, 21.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(219, 234, 254);
  const subtitle = safeText(`Target: ${targetGoal}   |   Readiness Score: ${gapReport.matchScore}%`);
  doc.text(doc.splitTextToSize(subtitle, usableWidth - 12)[0] || subtitle, margin + 6, 28);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.2);
  doc.setTextColor(pdfMeta.isFallback ? 254 : 187, pdfMeta.isFallback ? 243 : 247, pdfMeta.isFallback ? 199 : 208);
  doc.text(safeText(`Grounding Status: ${pdfMeta.badge}`), margin + 6, 34.5);
  y = 47;

  // Section 1: Summary
  writeWrapped('1. Candidate Assessment & Skill Gaps', 12, 'bold', [15, 61, 110], 6.8);
  writeWrapped(gapReport.candidateSummary, 9.5, 'normal', [30, 41, 59], 5);
  y += 2;
  writeWrapped(`Market Context: ${gapReport.marketContext}`, 9, 'italic', [71, 85, 105], 4.8);
  y += 3;

  if (pdfMeta.isFallback && gapReport.groundingNote) {
    const noteLines = measureLines(gapReport.groundingNote, 8.3, 'normal', usableWidth - 8);
    const noteHeight = noteLines.length * 4.2 + 6;
    ensureSpace(noteHeight + 4);
    doc.setFillColor(255, 251, 235);
    doc.setDrawColor(252, 211, 77);
    doc.roundedRect(margin, y - 1, usableWidth, noteHeight, 2, 2, 'FD');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.3);
    doc.setTextColor(146, 64, 14);
    let ny = y + 4;
    for (const line of noteLines) {
      doc.text(line, margin + 4, ny);
      ny += 4.2;
    }
    y += noteHeight + 4;
  }

  ensureSpace(16);
  writeWrapped('Priority Missing Skills:', 9.5, 'bold', [153, 27, 27], 5.4);
  for (const item of gapReport.missingSkills) {
    writeWrapped(`- ${item}`, 9, 'normal', [51, 65, 85], 4.7, 3);
  }
  y += 2.5;

  ensureSpace(16);
  writeWrapped('Recommended CV Improvements:', 9.5, 'bold', [15, 61, 110], 5.4);
  for (const item of gapReport.cvWeaknesses) {
    writeWrapped(`- ${item}`, 9, 'normal', [51, 65, 85], 4.7, 3);
  }
  y += 6;

  // Section 2: Roadmap (keep section heading + overview with at least first card header)
  ensureSpace(26);
  writeWrapped('2. Personalized 8-Week Action Plan', 12, 'bold', [15, 61, 110], 6.8);
  writeWrapped(roadmap.overview, 9.2, 'normal', [71, 85, 105], 4.9);
  y += 4;

  // Render each week card atomically (like CSS break-inside: avoid)
  for (const week of roadmap.weeks) {
    const padX = 4;
    const innerWidth = usableWidth - padX * 2;
    const headerLines = measureLines(`${week.period}: ${week.focus}`, 10, 'bold', innerWidth);
    const taskLinesList = week.tasks.map((task) =>
      measureLines(`- ${task}`, 9, 'normal', innerWidth - 2),
    );
    const resourcePrefix = week.resourceUrl ? 'Verified Resource' : 'Suggested Topic / Resource';
    const resourceText = `${resourcePrefix}: ${week.freeResource}${week.resourceUrl ? ` (${week.resourceUrl})` : ''}`;
    const resourceLines = measureLines(resourceText, 8.4, 'italic', innerWidth);
    const deliverableLines = measureLines(`Deliverable: ${week.deliverable}`, 8.8, 'bold', innerWidth);

    const headerBarHeight = Math.max(8, headerLines.length * 4.9 + 3.6);
    const tasksHeight = taskLinesList.reduce((sum, ls) => sum + ls.length * 4.5 + 0.8, 0);
    const cardHeight =
      headerBarHeight +
      4 +
      tasksHeight +
      2 +
      resourceLines.length * 4.2 +
      1.5 +
      deliverableLines.length * 4.5 +
      4.5;

    ensureSpace(cardHeight + 4);

    // Card outer border
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(203, 213, 225);
    doc.roundedRect(margin, y, usableWidth, cardHeight, 2.2, 2.2, 'FD');

    // Card header bar
    doc.setFillColor(239, 246, 255);
    doc.roundedRect(margin, y, usableWidth, headerBarHeight, 2.2, 2.2, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(15, 61, 110);
    let cy = y + 5.3;
    for (const hl of headerLines) {
      doc.text(hl, margin + padX, cy);
      cy += 4.9;
    }

    cy = y + headerBarHeight + 4.5;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(30, 41, 59);
    for (const tLines of taskLinesList) {
      for (const tl of tLines) {
        doc.text(tl, margin + padX + 1.5, cy);
        cy += 4.5;
      }
      cy += 0.8;
    }

    cy += 1.5;
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8.4);
    doc.setTextColor(week.resourceUrl ? 29 : 71, week.resourceUrl ? 78 : 85, week.resourceUrl ? 216 : 105);
    for (const rl of resourceLines) {
      doc.text(rl, margin + padX, cy);
      cy += 4.2;
    }

    cy += 1.5;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.8);
    doc.setTextColor(21, 128, 61);
    for (const dl of deliverableLines) {
      doc.text(dl, margin + padX, cy);
      cy += 4.5;
    }

    y += cardHeight + 4.5;
  }

  // Section 3: Recommended Capstone Project (atomic card with generous top spacing)
  if (roadmap.recommendedCapstoneProject) {
    const capHeading = '3. Recommended Capstone Project';
    const capBodyLines = measureLines(roadmap.recommendedCapstoneProject, 9.2, 'normal', usableWidth - 8);
    const capCardHeight = 11 + capBodyLines.length * 4.8 + 4;

    // Add generous spacing before capstone; if cramped near page bottom, push cleanly to next page
    if (y + 6 + capCardHeight > maxY) {
      startNewPage();
    } else {
      y += 6;
    }

    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(191, 219, 254);
    doc.roundedRect(margin, y, usableWidth, capCardHeight, 2.5, 2.5, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(15, 61, 110);
    doc.text(capHeading, margin + 4, y + 7.2);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.2);
    doc.setTextColor(30, 41, 59);
    let capY = y + 13;
    for (const line of capBodyLines) {
      doc.text(line, margin + 4, capY);
      capY += 4.8;
    }
    y += capCardHeight + 6;
  }

  // Section 4: Recommended Credentials (atomic block)
  if (roadmap.recommendedCertifications.length > 0) {
    const certLinesHeight = roadmap.recommendedCertifications.length * 5.2 + 12;
    ensureSpace(certLinesHeight);
    y += 2;
    writeWrapped('4. Recommended Credentials & Exams', 11, 'bold', [15, 61, 110], 6.4);
    for (const cert of roadmap.recommendedCertifications) {
      const label = `- ${cert.name} (${cert.provider})${cert.url ? ` - ${cert.url}` : ''}`;
      writeWrapped(label, 8.7, 'normal', [51, 65, 85], 4.6, 2);
    }
    y += 4;
  }

  // Section 5: Verified Web Sources
  const allSources = [...roadmap.verifiedSources, ...gapReport.verifiedSources].filter(
    (src, idx, arr) => arr.findIndex((x) => x.url === src.url) === idx,
  );
  if (allSources.length > 0) {
    const sectionNum = roadmap.recommendedCertifications.length > 0 ? 5 : 4;
    ensureSpace(22);
    y += 2;
    writeWrapped(`${sectionNum}. Verified Web Sources`, 11, 'bold', [15, 61, 110], 6.4);
    for (const src of allSources.slice(0, 10)) {
      writeWrapped(`- ${src.title}: ${src.url}`, 8.2, 'normal', [71, 85, 105], 4.3, 2);
    }
  }

  // Consistent footers with page numbers on every page
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setDrawColor(226, 232, 240);
    doc.line(margin, pageHeight - 12, pageWidth - margin, pageHeight - 12);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text('Generated by TaleemPath AI', margin, pageHeight - 7.5);
    doc.text(`Page ${p} of ${totalPages}`, pageWidth - margin, pageHeight - 7.5, { align: 'right' });
  }

  const slug = safeText(targetGoal).toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 32);
  doc.save(`TaleemPath_AI_Roadmap_${slug || 'plan'}.pdf`);
}
