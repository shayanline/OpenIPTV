import { readXmltvIndex, type XmltvRequest, type XmltvResult } from "./xmltv";

const scope = self as unknown as {
  onmessage: (event: MessageEvent<XmltvRequest>) => void;
  postMessage: (result: XmltvResult | null) => void;
};

scope.onmessage = ({ data }) => {
  void readXmltvIndex(data).then(
    (index) => scope.postMessage(index),
    () => scope.postMessage(null),
  );
};
