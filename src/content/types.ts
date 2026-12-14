import type { Budget, Section, Trip } from './schema';

export type ImageSource = { src: string; srcset: string; variants: string[]; width: number; height: number };
export type CompiledSection = {
  meta: Section;
  html: string;
  blockIds: string[];
  images: ImageSource[];
  cover?: ImageSource;
};
export type CompiledTrip = {
  meta: Trip;
  sections: CompiledSection[];
  checklistAliases?: Record<string, string>;
  publishedInk?: string;
  pdfs: string[];
  budget?: Budget;
  cover?: ImageSource;
};
