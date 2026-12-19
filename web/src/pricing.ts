import { createContext, useContext } from "react";
import type { Currency, Price } from "./types";

export const CurrencyContext = createContext<Currency>("CNY");
export const useCurrency = () => useContext(CurrencyContext);
export const matchPrice = (prices: Price[], model: string) =>
  prices.find((p) => p.model === model || p.aliases.includes(model));
