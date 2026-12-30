"""Stands in for the desktop's notifications in a check: writes what it is told
to a file, one JSON object a line, and presses the one whose number is written
into the other file."""
import json
import os
import sys

from gi.repository import Gio, GLib

told, press = sys.argv[1:]
INTERFACE = """<node><interface name='org.freedesktop.Notifications'>
<method name='Notify'><arg type='s' direction='in'/><arg type='u' direction='in'/><arg type='s' direction='in'/>
<arg type='s' direction='in'/><arg type='s' direction='in'/><arg type='as' direction='in'/><arg type='a{sv}' direction='in'/>
<arg type='i' direction='in'/><arg type='u' direction='out'/></method>
<signal name='ActionInvoked'><arg type='u'/><arg type='s'/></signal></interface></node>"""
number = 0
bus = Gio.bus_get_sync(Gio.BusType.SESSION)


def called(_bus, _sender, _path, _interface, _method, parameters, answer):
    global number
    number += 1
    _app, _old, _icon, title, body, actions, _hints, _time = parameters.unpack()
    with open(told, "a", encoding="utf-8") as file:
        file.write(json.dumps({"number": number, "title": title, "body": body, "actions": actions}) + "\n")
    answer.return_value(GLib.Variant("(u)", (number,)))


def look():
    if os.path.exists(press):
        pressed = int(open(press, encoding="utf-8").read())
        os.remove(press)
        bus.emit_signal(None, "/org/freedesktop/Notifications", "org.freedesktop.Notifications", "ActionInvoked", GLib.Variant("(us)", (pressed, "default")))
    return True


bus.register_object("/org/freedesktop/Notifications", Gio.DBusNodeInfo.new_for_xml(INTERFACE).interfaces[0], called, None, None)
Gio.bus_own_name_on_connection(bus, "org.freedesktop.Notifications", Gio.BusNameOwnerFlags.NONE, lambda *_: open(told, "a").close(), None)
GLib.timeout_add(100, look)
GLib.MainLoop().run()
