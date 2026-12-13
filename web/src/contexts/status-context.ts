import { createContext } from "react";
import type { StatusResponse } from "@/lib/api";

export const StatusContext = createContext<StatusResponse | null>(null);
