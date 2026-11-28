export const exampleCategories = [
  "Peer groups",
  "Community",
  "One-to-one",
] as const;

type ExampleCategory = (typeof exampleCategories)[number];

type SupportExample = Readonly<{
  id: string;
  category: ExampleCategory;
  title: string;
  description: string;
  position: readonly [x: number, y: number];
}>;

export const supportExamples: readonly SupportExample[] = [
  {
    id: "peer-listening",
    category: "Peer groups",
    title: "Peer listening circle",
    description:
      "A small group where people with shared experiences take turns to talk or listen.",
    position: [18, 20],
  },
  {
    id: "wellbeing-walk",
    category: "Community",
    title: "Walk-and-talk group",
    description: "A group walk with room for conversation along the way.",
    position: [47, 15],
  },
  {
    id: "young-people",
    category: "One-to-one",
    title: "Youth listening session",
    description:
      "A space for a young person to talk privately with a trained listener.",
    position: [79, 24],
  },
  {
    id: "bereavement",
    category: "Peer groups",
    title: "Bereavement peer group",
    description:
      "People who have lost someone share how they are getting through day-to-day life.",
    position: [29, 49],
  },
  {
    id: "creative-group",
    category: "Community",
    title: "Creative wellbeing group",
    description:
      "People spend time together doing simple activities such as drawing or making things.",
    position: [60, 43],
  },
  {
    id: "befriending",
    category: "One-to-one",
    title: "Befriending call",
    description:
      "A phone conversation with a volunteer for someone who would like more company.",
    position: [86, 56],
  },
  {
    id: "carers",
    category: "Peer groups",
    title: "Carers’ peer group",
    description:
      "People who care for a family member or friend share what caring is like for them.",
    position: [16, 79],
  },
  {
    id: "social-drop-in",
    category: "Community",
    title: "Community social drop-in",
    description:
      "An informal gathering where people can meet, chat and spend time together.",
    position: [48, 78],
  },
  {
    id: "online-listening",
    category: "One-to-one",
    title: "Online listening chat",
    description:
      "A text-based conversation with a listener for someone who prefers to type.",
    position: [74, 83],
  },
];
