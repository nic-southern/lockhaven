// Command core is the connection part of the Lockhaven app, built as a shared
// library that the Flutter side loads. Requests and replies are JSON; terminal
// output and pictures go across as plain bytes.
package main

/*
#include <stdint.h>
#include <stdlib.h>
typedef void (*lh_event)(int32_t kind, int64_t id, void *data, int64_t size);
static void lh_send(lh_event event, int32_t kind, int64_t id, void *data, int64_t size) {
	event(kind, id, data, size);
}
*/
import "C"

import (
	"unsafe"
)

const (
	eventReply  = 1 // id is the request; data is JSON.
	eventOutput = 2 // id is the terminal; data is bytes.
	eventFrame  = 3 // id is the screen; no data.
	eventText   = 4 // id is the screen; data is what was copied there.
	eventEnded  = 5 // id is the terminal or screen; data is a message or empty.
)

var app *core

func main() {}

//export lh_start
func lh_start(event C.lh_event, dataDir *C.char) {
	app = newCore(C.GoString(dataDir), func(kind int, id int64, data []byte) {
		var copied unsafe.Pointer
		if len(data) > 0 {
			copied = C.CBytes(data) // The app gives it back through lh_free.
		}
		C.lh_send(event, C.int32_t(kind), C.int64_t(id), copied, C.int64_t(len(data)))
	})
}

//export lh_free
func lh_free(data unsafe.Pointer) { C.free(data) }

//export lh_request
func lh_request(id C.int64_t, data unsafe.Pointer, size C.int64_t) {
	request := C.GoBytes(data, C.int(size))
	go app.handle(int64(id), request)
}

//export lh_shell_write
func lh_shell_write(id C.int64_t, data unsafe.Pointer, size C.int64_t) C.int32_t {
	if s := app.shell(int64(id)); s != nil && s.Write(C.GoBytes(data, C.int(size))) == nil {
		return 1
	}
	return 0
}

//export lh_shell_read
func lh_shell_read(id, size C.int64_t) {
	if s := app.shell(int64(id)); s != nil {
		s.Read(int(size))
	}
}

//export lh_shell_resize
func lh_shell_resize(id C.int64_t, columns, rows C.int32_t) {
	if s := app.shell(int64(id)); s != nil {
		s.Resize(int(columns), int(rows))
	}
}

//export lh_screen_copy
func lh_screen_copy(id C.int64_t, to unsafe.Pointer, size C.int64_t, width, height *C.int32_t) C.int32_t {
	s := app.screen(int64(id))
	if s == nil {
		return 0
	}
	w, h, copied := s.Copy(unsafe.Slice((*byte)(to), int(size)))
	*width, *height = C.int32_t(w), C.int32_t(h)
	if copied {
		return 1
	}
	return 0
}

//export lh_screen_pointer
func lh_screen_pointer(id C.int64_t, x, y, buttons C.int32_t) {
	if s := app.screen(int64(id)); s != nil {
		s.Pointer(int(x), int(y), byte(buttons))
	}
}

//export lh_screen_key
func lh_screen_key(id C.int64_t, keysym C.uint32_t, down C.int32_t) {
	if s := app.screen(int64(id)); s != nil {
		s.Key(uint32(keysym), down != 0)
	}
}

//export lh_close
func lh_close(id C.int64_t) { app.close(int64(id)) }
