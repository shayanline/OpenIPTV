import { type BuiltGuide, createGuideProcessor, type GuideRequest } from "./guideBuilder";

const scope = self as unknown as {
  onmessage: (event: MessageEvent<GuideRequest>) => void;
  postMessage: (message: { result?: BuiltGuide | boolean; error?: string }) => void;
};
const process = createGuideProcessor();

scope.onmessage = ({ data }) => {
  try {
    scope.postMessage({ result: process(data) });
  } catch (error) {
    scope.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
