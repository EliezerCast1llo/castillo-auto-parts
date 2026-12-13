import "server-only";
import { createSealedBox } from "../sealed-box";
import { boxfulError } from "./config";

export const { seal, unseal } = createSealedBox(boxfulError);
