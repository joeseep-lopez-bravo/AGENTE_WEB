import "./zodConfig";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { fixturesEnabled } from "./devFlags";
import { createRestModelCatalog, createRestReviewService, createRestRunService } from "./features/review";
import "./styles.css";

const container = document.getElementById("root");
if (container === null) {
  throw new Error("Root element #root not found.");
}

// The real agent is the default. Fixtures and the scenario selector exist only in a development run
// opened with `?escenarios`; in a production build this flag is always false.
const useFixtures = fixturesEnabled(import.meta.env.DEV, window.location.search);

createRoot(container).render(
  <StrictMode>
    {useFixtures ? (
      <App showScenarioSelector />
    ) : (
      <App
        service={createRestReviewService()}
        modelCatalog={createRestModelCatalog()}
        runService={createRestRunService()}
        showScenarioSelector={false}
      />
    )}
  </StrictMode>,
);
