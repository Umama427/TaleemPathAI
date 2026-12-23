import { jsPDF } from 'jspdf';
import type { GapReport, RoadmapReport } from '../types';

function safeText(input: string): string {
  return (input || '')
    .replace(/[\u2014\u2013]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2022/g, '-')
    .replace(/[^\x09\x0A\x0D\x20-\x7E]/g, ' ');
}

export function downloadRoadmapPdf(
  targetGoal: string,
  gapReport: GapReport,
  roadmap: RoadmapReport,
): void {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 15;
  const usableWidth = pageWidth - margin * 2;
  let y = 18;

  const ensureSpace = (needed: number) => {
    if (y + needed > pageHeight - 16) {
      doc.addPage();
      y = 18;
    }
  };

  const writeWrapped = (
    text: string,
    fontSize: number,
    style: 'normal' | 'bold' | 'italic',
    color: [number, number, number],
    lineHeight = 5.2,
    indent = 0,
  ) => {
    doc.setFont('helvetica', style);
    doc.setFontSize(fontSize);
    doc.setTextColor(...color);
    const lines = doc.splitTextToSize(safeText(text), usableWidth - indent) as string[];
    for (const line of lines) {
      ensureSpace(lineHeight + 1);
      doc.text(line, margin + indent, y);
      y += lineHeight;
    }
  };

  // Header Banner
  doc.setFillColor(15, 61, 110);
  doc.roundedRect(margin, 12, usableWidth, 24, 3, 3, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.setTextColor(255, 255, 255);
  doc.text('TaleemPath AI — Verified Career & Scholarship Roadmap', margin + 6, 22);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(219, 234, 254);
  const subtitle = safeText(`Target: ${targetGoal}   |   Readiness Score: ${gapReport.matchScore}%`);
  doc.text(doc.splitTextToSize(subtitle, usableWidth - 12)[0] || subtitle, margin + 6, 29);
  y = 44;

  // Section 1: Summary
  writeWrapped('1. Candidate Assessment & Skill Gaps', 12, 'bold', [15, 61, 110], 7);
  writeWrapped(gapReport.candidateSummary, 9.5, 'normal', [30, 41, 59], 5);
  y += 2;
  writeWrapped(`Market Context: ${gapReport.marketContext}`, 9, 'italic', [71, 85, 105], 4.8);
  y += 3;

  writeWrapped('Priority Missing Skills:', 9.5, 'bold', [153, 27, 27], 5.4);
  for (const item of gapReport.missingSkills) {
    writeWrapped(`- ${item}`, 9, 'normal', [51, 65, 85], 4.7, 3);
  }
  y += 2;

  writeWrapped('Recommended CV Improvements:', 9.5, 'bold', [15, 61, 110], 5.4);
  for (const item of gapReport.cvWeaknesses) {
    writeWrapped(`- ${item}`, 9, 'normal', [51, 65, 85], 4.7, 3);
  }
  y += 5;

  // Section 2: Roadmap
  writeWrapped('2. Personalized 8-Week Action Plan', 12, 'bold', [15, 61, 110], 7);
  writeWrapped(roadmap.overview, 9.2, 'normal', [71, 85, 105], 4.9);
  y += 3;

  for (const week of roadmap.weeks) {
    ensureSpace(26);
    doc.setFillColor(239, 246, 255);
    doc.roundedRect(margin, y - 4, usableWidth, 8, 1.5, 1.5, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(15, 61, 110);
    doc.text(safeText(`${week.period}: ${week.focus}`), margin + 3, y + 1.2);
    y += 8;

    for (const task of week.tasks) {
      writeWrapped(`- ${task}`, 9, 'normal', [30, 41, 59], 4.6, 3);
    }
    writeWrapped(
      `Resource: ${week.freeResource}${week.resourceUrl ? ` (${week.resourceUrl})` : ''}`,
      8.5,
      'italic',
      [29, 78, 216],
      4.5,
      3,
    );
    writeWrapped(`Deliverable: ${week.deliverable}`, 8.8, 'bold', [21, 128, 61], 4.8, 3);
    y += 4;
  }

  if (roadmap.recommendedCapstoneProject) {
    ensureSpace(18);
    y += 2;
    writeWrapped('3. Recommended Capstone Project', 11, 'bold', [15, 61, 110], 6.5);
    writeWrapped(roadmap.recommendedCapstoneProject, 9.2, 'normal', [30, 41, 59], 4.9);
  }

  const allSources = [...roadmap.verifiedSources, ...gapReport.verifiedSources].filter(
    (src, idx, arr) => arr.findIndex((x) => x.url === src.url) === idx,
  );
  if (allSources.length > 0) {
    ensureSpace(16);
    y += 5;
    writeWrapped('4. Verified Web Sources', 11, 'bold', [15, 61, 110], 6.5);
    for (const src of allSources.slice(0, 10)) {
      writeWrapped(`- ${src.title}: ${src.url}`, 8.2, 'normal', [71, 85, 105], 4.3, 2);
    }
  }

  const slug = safeText(targetGoal).toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 32);
  doc.save(`TaleemPath_AI_Roadmap_${slug || 'plan'}.pdf`);
}
