"use client";

import { CardsScreen } from "@/components/CardsScreen";
import { WithSession } from "@/components/WithSession";

export default function Page() {
  return <WithSession>{() => <CardsScreen />}</WithSession>;
}
