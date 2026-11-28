import {
  BookOpen,
  ListChecks,
  MapPin,
  Sparkle,
} from "@phosphor-icons/react/ssr";

export const mentalSupportTools = [
  { href: "/todo", label: "To-do", Icon: ListChecks },
  { href: "/personal-memory", label: "Memory", Icon: BookOpen },
  { href: "/support-around-you", label: "Support Around You", Icon: MapPin },
  { href: "/fun-facts", label: "Fun Facts", Icon: Sparkle },
] as const;
