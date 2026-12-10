export type Course = { code: string; title: string; units: string; rating: number; hours: number; quarters: string[]; ger: string[] };

export const COURSES: Course[] = [
  { code: 'CS 106B', title: 'Programming Abstractions', units: '3-5', rating: 4.4, hours: 14, quarters: ['Aut', 'Win', 'Spr'], ger: ['WAYS-AQR', 'WAYS-FR'] },
  { code: 'CS 107', title: 'Computer Organization and Systems', units: '3-5', rating: 4.2, hours: 16, quarters: ['Aut', 'Win', 'Spr'], ger: [] },
  { code: 'CS 147', title: 'Introduction to Human-Computer Interaction Design', units: '3-5', rating: 4.5, hours: 11, quarters: ['Aut'], ger: ['WAYS-CE'] },
  { code: 'CS 161', title: 'Design and Analysis of Algorithms', units: '3-5', rating: 4.6, hours: 12, quarters: ['Aut', 'Win'], ger: ['WAYS-FR'] },
  { code: 'CS 221', title: 'Artificial Intelligence: Principles and Techniques', units: '3-4', rating: 3.9, hours: 15, quarters: ['Aut', 'Spr'], ger: [] },
  { code: 'PWR 1', title: 'Writing and Rhetoric 1', units: '4', rating: 4.1, hours: 8, quarters: ['Aut', 'Win', 'Spr'], ger: ['Writing 1'] },
];

export type Section = { name: string; days: string; time: string; room: string; waitlist: number; instructor?: string };
export type Review = { quarter: string; date: string; rating: number; text: string };

export const CS161 = {
  code: 'CS 161',
  title: 'Design and Analysis of Algorithms',
  description: 'Worst and average case analysis, recurrences, sorting, graph algorithms, and dynamic programming.',
  units: '3-5',
  grading: 'Letter or CR/NC',
  ger: 'WAYS-FR',
  rating: 4.6,
  enrolled: 212,
  sections: [
    { name: 'Lecture', days: 'Mon, Wed', time: '10:30-11:50', room: 'Hewlett 200', waitlist: 0, instructor: 'Rivera' },
    { name: 'Section 1', days: 'Thu', time: '1:30-2:20', room: 'Gates B03', waitlist: 4, instructor: 'Okafor' },
    { name: 'Section 2', days: 'Fri', time: '9:30-10:20', room: 'Gates B12', waitlist: 0 },
  ] as Section[],
  reviews: [
    { quarter: 'Winter 2026', date: '2026-03-14', rating: 5, text: 'Hard but fair. The problem sets taught me more than the lectures did, so go to section every week.' },
    { quarter: 'Autumn 2025', date: '2025-12-09', rating: 4, text: 'Lots of proofs, so start the problem sets early. Office hours get crowded the night before they are due.' },
    { quarter: 'Winter 2025', date: '2025-03-20', rating: 4, text: 'Great lectures and a fair final. Dynamic programming finally clicked for me halfway through the quarter.' },
  ] as Review[],
};

export type Quarter = { name: string; courses: { code: string; title: string; units: number }[] };

export const PLAN: Quarter[] = [
  {
    name: 'Autumn',
    courses: [
      { code: 'CS 161', title: 'Design and Analysis of Algorithms', units: 5 },
      { code: 'CS 147', title: 'Introduction to Human-Computer Interaction Design', units: 4 },
      { code: 'PWR 1', title: 'Writing and Rhetoric 1', units: 4 },
    ],
  },
  {
    name: 'Winter',
    courses: [
      { code: 'CS 107', title: 'Computer Organization and Systems', units: 5 },
      { code: 'CS 103', title: 'Mathematical Foundations of Computing', units: 5 },
      { code: 'MATH 51', title: 'Linear Algebra and Differential Calculus', units: 5 },
      { code: 'PHYSICS 41', title: 'Mechanics', units: 4 },
      { code: 'PE 101', title: 'Beginning Rock Climbing', units: 2 },
    ],
  },
  {
    name: 'Spring',
    courses: [
      { code: 'CS 221', title: 'Artificial Intelligence: Principles and Techniques', units: 4 },
      { code: 'STATS 116', title: 'Theory of Probability', units: 4 },
      { code: 'CS 194', title: 'Software Project', units: 3 },
    ],
  },
  { name: 'Summer', courses: [] },
];
