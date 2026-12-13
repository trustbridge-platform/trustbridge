import { Router } from "express";
import { getPublicConfig } from "../services/stellar.js";

const router = Router();

// Public: tells the client which Stellar network the API is connected to.
router.get("/", (req, res) => {
  res.json(getPublicConfig());
});

export default router;
