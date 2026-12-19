import { readXmltvIndex, type XmltvIndex, type XmltvRequest } from "./xmltv";

const scope = self as unknown as {
  onmessage: (event: MessageEvent<XmltvRequest>) => void;
  postMessage: (result: XmltvIndex | null) => void;
};

scope.onmessage = ({ data }) => {
  void readXmltvIndex(data).then(
    (index) => scope.postMessage(index),
    () => scope.postMessage(null),
  );
};
