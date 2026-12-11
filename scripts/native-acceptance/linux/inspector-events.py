"""Capture native inspector events in the published-package motion comparison."""
import json
import time

import pyatspi
from gi.repository import GLib


def snapshot(node, event):
    item = {"time": time.monotonic(), "event": event}
    try:
        item["description"] = node.description
        value = node.queryValue()
        item["value"] = [value.currentValue, value.minimumValue, value.maximumValue]
        targets = []
        for relation in node.getRelationSet():
            if relation.getRelationType() == pyatspi.RELATION_DESCRIBED_BY:
                for index in range(relation.getNTargets()):
                    target = relation.getTarget(index)
                    targets.append([target.getRoleName(), target.name])
        item["described_by"] = targets
    except Exception as error:
        item["error"] = str(error)
    print(json.dumps(item), flush=True)
    return False


def receive(event):
    node = event.source
    if node.name != "Resize inspector":
        return
    snapshot(node, event.type)
    if event.type == "object:state-changed:focused" and event.detail1:
        for delay in (100, 500, 1000):
            GLib.timeout_add(delay, snapshot, node, f"focus+{delay}ms")


pyatspi.Registry.registerEventListener(receive, "object:state-changed:focused",
                                      "object:property-change", "object:value-changed")
pyatspi.Registry.start()
