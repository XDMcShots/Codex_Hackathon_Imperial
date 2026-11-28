export const companionPets = ["cat", "capybara"] as const;

export type CompanionPet = (typeof companionPets)[number];

export type CompanionPreference = Readonly<{ pet: CompanionPet | null }>;
