import registerPart1 from "./parts/part-01.js";
import registerPart2 from "./parts/part-02.js";
import registerPart3 from "./parts/part-03.js";
import registerPart4 from "./parts/part-04.js";
import registerPart5 from "./parts/part-05.js";
import registerPart6 from "./parts/part-06.js";
import registerPart7 from "./parts/part-07.js";

import $protobuf from "../src/foundation/protobuf-minimal.js";

const $Reader = $protobuf.Reader, $Writer = $protobuf.Writer, $util = $protobuf.util;

const $root = $protobuf.roots["default"] || ($protobuf.roots["default"] = {});

function longToString(value, unsigned) {
	if (typeof value === "string") {
		return value;
	}
	if (typeof value === "number") {
		return String(value);
	}

	if (value && typeof value.low === "number" && typeof value.high === "number") {
		const lo = BigInt(value.low >>> 0);
		const hi = BigInt(value.high >>> 0);
		const combined = (hi << 32n) | lo;
		if (!unsigned && value.high < 0) {
			return (combined - (1n << 64n)).toString();
		}
		return combined.toString();
	}
	return String(value);
}

function longToNumber(value, unsigned) {
	if (typeof value === "number") {
		return value;
	}
	if (typeof value === "string") {
		return Number(value);
	}

	if (value && typeof value.low === "number" && typeof value.high === "number") {
		const lo = BigInt(value.low >>> 0);
		const hi = BigInt(value.high >>> 0);
		const combined = (hi << 32n) | lo;
		if (!unsigned && value.high < 0) {
			return Number(combined - (1n << 64n));
		}
		return Number(combined);
	}
	return Number(value);
}

export const proto = $root.proto = (() => {

    const proto = {};

    registerPart1(proto, $protobuf, $root, $Reader, $Writer, $util, longToString, longToNumber);
    registerPart2(proto, $protobuf, $root, $Reader, $Writer, $util, longToString, longToNumber);
    registerPart3(proto, $protobuf, $root, $Reader, $Writer, $util, longToString, longToNumber);
    registerPart4(proto, $protobuf, $root, $Reader, $Writer, $util, longToString, longToNumber);
    registerPart5(proto, $protobuf, $root, $Reader, $Writer, $util, longToString, longToNumber);
    registerPart6(proto, $protobuf, $root, $Reader, $Writer, $util, longToString, longToNumber);
    registerPart7(proto, $protobuf, $root, $Reader, $Writer, $util, longToString, longToNumber);

    return proto;
})();

export { $root as default };
