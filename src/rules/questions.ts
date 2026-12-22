import type { CustomRule } from './types.js';

/** Die neun GSZ-Standardfragen. Die Rechenlogik ist fest (engine.ts); der Anzeigetext lässt sich ändern. */
export const BUILTIN_QUESTIONS: { id: string; title: string; needs: string }[] = [
  { id: 'q1', title: 'Wie viele neue Bäume werden gepflanzt?', needs: 'Bäume' },
  { id: 'q2', title: 'Wie viele Bäume werden gefällt?', needs: 'Bäume' },
  { id: 'q3', title: 'Gibt es bestehende Werkleitungen unterhalb/innerhalb von Baumgruben?', needs: 'Bäume, bestehende Werkleitungen' },
  { id: 'q4', title: 'Werden neue Werkleitungen unterhalb / im Nahbereich von bestehenden/neuen Bäumen projektiert?', needs: 'Bäume, neue Werkleitungen' },
  { id: 'q5', title: 'Ist ausreichend Substrat bzw. Erweiterungen projektiert worden?', needs: 'neue Bäume, Substrat/Baumgruben' },
  { id: 'q6', title: 'Werden GSZ-Flächen als Bauinstallationsflächen verwendet?', needs: 'GSZ-Flächen, Bauinstallationsflächen' },
  { id: 'q7', title: 'Werden Naturschutz- bzw. Landschaftsschutzobjekte tangiert?', needs: 'Schutzobjekte' },
  { id: 'q8', title: 'Werden ökologisch wertvolle Flächen tangiert?', needs: 'ökologisch wertvolle Flächen' },
  { id: 'q9', title: 'Werden GDP-Objekte tangiert?', needs: 'GDP-Objekte' },
];

/** Eine Frage in der Liste: Standardfrage oder eigene Regel. */
export type GszQuestion = {
  id: string;
  title: string;
  kind: 'builtin' | 'custom';
  enabled: boolean;
  /** Nur bei Standardfragen: was im Modell vorhanden sein muss. */
  needs?: string;
  /** Nur bei eigenen Fragen. */
  rule?: CustomRule;
};
