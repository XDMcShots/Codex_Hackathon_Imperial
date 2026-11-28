type Source = Readonly<{
  name: string;
  href: `https://${string}`;
}>;

export type SupportResource = Readonly<{
  id: string;
  category: string;
  title: string;
  description: string;
  linkLabel: string;
  source: Source;
}>;

export const englandSupportResources = [
  {
    id: "gp",
    category: "GP",
    title: "Your GP surgery",
    description:
      "A GP can help you work out what kind of mental health support you need and refer you to a service.",
    linkLabel: "Find local NHS services",
    source: {
      name: "NHS",
      href: "https://www.nhs.uk/nhs-services/mental-health-services/how-to-find-local-mental-health-services/",
    },
  },
  {
    id: "talking-therapies",
    category: "Talking therapy",
    title: "NHS talking therapies",
    description:
      "Explore NHS support for anxiety or low mood. The NHS finder explains who can refer themselves and how to get started.",
    linkLabel: "Find NHS talking therapies",
    source: {
      name: "NHS",
      href: "https://www.nhs.uk/nhs-services/mental-health-services/find-nhs-talking-therapies-for-anxiety-and-depression/",
    },
  },
  {
    id: "community",
    category: "Community",
    title: "Your local Mind",
    description:
      "Search by town or postcode to see what your local Mind offers. Services vary by area.",
    linkLabel: "Find your local Mind",
    source: {
      name: "Mind",
      href: "https://www.mind.org.uk/information-support/local-minds/",
    },
  },
] as const satisfies readonly SupportResource[];

export const englandUrgentSupportSource = {
  name: "NHS",
  href: "https://www.nhs.uk/nhs-services/mental-health-services/",
} as const satisfies Source;

export const urgentHumanSupportResources = [
  {
    name: "Find crisis support in your country or region (IASP)",
    href: "https://www.iasp.info/crisis-centres-helplines/",
  },
  {
    name: "England · NHS urgent mental health help",
    href: "https://www.nhs.uk/nhs-services/mental-health-services/where-to-get-urgent-help-for-mental-health/",
  },
  {
    name: "United States · SAMHSA crisis support",
    href: "https://www.samhsa.gov/find-support/in-crisis",
  },
] as const satisfies readonly Source[];

export type WellbeingFact = Readonly<{
  id: string;
  title: string;
  description: string;
  source: Source;
}>;

const nhsWellbeingSource = {
  name: "NHS wellbeing guide",
  href: "https://www.nhs.uk/mental-health/self-help/guides-tools-and-activities/five-steps-to-mental-wellbeing/",
} as const satisfies Source;

export const wellbeingFacts = [
  {
    id: "conversation",
    title: "Some conversations are easier side by side",
    description:
      "Talking about how you feel can be easier while you walk, cook or do something together. The activity can take some pressure off making eye contact.",
    source: {
      name: "NHS Every Mind Matters",
      href: "https://www.nhs.uk/every-mind-matters/mental-wellbeing-tips/how-to-talk-about-your-mental-health/",
    },
  },
  {
    id: "movement",
    title: "A walk counts as being active",
    description:
      "Physical activity can lift your mood. A walk is one way to get moving, and choosing something you enjoy can make it easier to keep doing it.",
    source: nhsWellbeingSource,
  },
  {
    id: "learning",
    title: "A new recipe can build confidence",
    description:
      "Learning a skill can build self-confidence. Cooking something new is one way to practise a skill in everyday life.",
    source: nhsWellbeingSource,
  },
  {
    id: "kindness",
    title: "A small thank-you can help you feel more connected",
    description:
      "Small acts of kindness can help you connect with other people. Thanking someone for something they did is one example.",
    source: nhsWellbeingSource,
  },
] as const satisfies readonly WellbeingFact[];
